import {
  ConflictException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { SessionService } from './session.service';
import { ROLE_CAPABILITIES } from '@orderwise/shared';
import type { MemberRole } from '@orderwise/prisma';

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
}

/** Claims carried by an access token: identity + the jti tracked in Redis. */
export interface AccessPayload extends AuthUser {
  jti: string;
  exp?: number;
}

/** Refresh tokens also remember the access jti issued with them so rotation can revoke it. */
export interface RefreshPayload extends AuthUser {
  jti: string;
  ajti?: string;
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
}

function authError(code: string, message: string) {
  return new UnauthorizedException({ statusCode: 401, code, message });
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly sessions: SessionService,
  ) {}

  private refreshSecret(): string {
    return this.config.get<string>('JWT_REFRESH_SECRET')!;
  }

  /** Signs a fresh access+refresh pair and registers both jti in Redis. */
  private async issue(user: AuthUser): Promise<TokenPair> {
    const base: AuthUser = { id: user.id, email: user.email, fullName: user.fullName };
    const accessJti = randomUUID();
    const refreshJti = randomUUID();
    const accessToken = this.jwt.sign(base, {
      jwtid: accessJti,
      expiresIn: this.sessions.accessTtlSec,
    });
    const refreshToken = this.jwt.sign(
      { ...base, ajti: accessJti },
      {
        secret: this.refreshSecret(),
        jwtid: refreshJti,
        expiresIn: this.sessions.refreshTtlSec,
      },
    );
    await this.sessions.register(user.id, accessJti, refreshJti);
    return { accessToken, refreshToken };
  }

  async register(email: string, password: string, fullName: string, phone?: string) {
    const exists = await this.prisma.user.findUnique({ where: { email } });
    if (exists) throw new ConflictException('Email already registered');

    const passwordHash = await bcrypt.hash(password, 10);
    const user = await this.prisma.user.create({
      data: { email, passwordHash, fullName, phone },
    });

    const tokens = await this.issue(user);
    const { passwordHash: _ph, deletedAt: _d, ...safe } = user;
    return { user: safe, ...tokens };
  }

  async login(email: string, password: string) {
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
      throw new UnauthorizedException('Invalid credentials');
    }
    if (user.status !== 'ACTIVE') throw new UnauthorizedException('Invalid credentials');

    const tokens = await this.issue(user);
    const { passwordHash: _ph, deletedAt: _d, ...safe } = user;
    return { user: safe, ...tokens };
  }

  /**
   * Current user + all shops they belong to (with role + capabilities).
   * This is what a client uses after login to know which shops to render and
   * which picks to offer in a shop-switcher.
   */
  async me(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || user.status !== 'ACTIVE') throw new UnauthorizedException();
    const memberships = await this.prisma.shopMember.findMany({
      where: { userId },
      include: { shop: true },
    });
    const shops = memberships.map((m) => ({
      id: m.shopId,
      name: m.shop.name,
      slug: m.shop.slug,
      role: m.role,
      capabilities: Array.from(
        ROLE_CAPABILITIES[m.role as MemberRole] ?? [],
      ),
    }));
    const { passwordHash: _ph, deletedAt: _d, ...safe } = user;
    return { user: safe, shops };
  }

  /**
   * Rotates a refresh token. The old refresh jti is single-use: presenting a
   * validly-signed token whose jti is already gone means it was replayed, so
   * every session of that user is purged.
   */
  async refresh(token: string | undefined): Promise<TokenPair> {
    if (!token) throw authError('AUTH_TOKEN_INVALID', 'Missing refresh token');

    let payload: RefreshPayload;
    try {
      payload = this.jwt.verify<RefreshPayload>(token, { secret: this.refreshSecret() });
    } catch {
      throw authError('AUTH_TOKEN_INVALID', 'Invalid refresh token');
    }
    if (!payload.jti) throw authError('AUTH_TOKEN_INVALID', 'Invalid refresh token');

    const owner = await this.sessions.consumeRefresh(payload.jti);
    if (!owner || owner !== payload.id) {
      await this.sessions.revokeAllForUser(payload.id);
      this.logger.warn(`Refresh token reuse detected for user ${payload.id}; all sessions revoked`);
      throw authError('AUTH_REFRESH_REUSE_DETECTED', 'Refresh token reuse detected');
    }
    if (payload.ajti) await this.sessions.revokeAccess(payload.ajti);

    const user = await this.prisma.user.findUnique({ where: { id: payload.id } });
    if (!user || user.status !== 'ACTIVE') {
      await this.sessions.revokeAllForUser(payload.id);
      throw authError('AUTH_TOKEN_REVOKED', 'Account is not active');
    }
    return this.issue(user);
  }

  /** Revokes the jti of whichever tokens the caller still holds. Never throws for bad tokens. */
  async logout(accessToken?: string, refreshToken?: string): Promise<void> {
    if (accessToken) {
      try {
        const p = this.jwt.verify<AccessPayload>(accessToken, { ignoreExpiration: true });
        if (p.jti) await this.sessions.revokeAccess(p.jti);
      } catch {
        /* unverifiable token: nothing to revoke */
      }
    }
    if (refreshToken) {
      try {
        const p = this.jwt.verify<RefreshPayload>(refreshToken, {
          secret: this.refreshSecret(),
          ignoreExpiration: true,
        });
        if (p.jti) await this.sessions.revokeRefresh(p.jti);
        if (p.ajti) await this.sessions.revokeAccess(p.ajti);
      } catch {
        /* unverifiable token: nothing to revoke */
      }
    }
  }
}
