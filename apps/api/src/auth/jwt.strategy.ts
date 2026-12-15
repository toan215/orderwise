import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { Strategy } from 'passport-jwt';
import type { Request } from 'express';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { SessionService } from './session.service';
import { ACCESS_COOKIE } from './auth.cookies';
import type { AccessPayload } from './auth.service';

/** Reads the access token from the HttpOnly cookie only — never from headers or query. */
export function accessTokenFromCookie(req: Request): string | null {
  return req?.cookies?.[ACCESS_COOKIE] ?? null;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly sessions: SessionService,
  ) {
    super({
      jwtFromRequest: accessTokenFromCookie,
      ignoreExpiration: false,
      secretOrKey: config.get<string>('JWT_ACCESS_SECRET')!,
    });
  }

  async validate(payload: AccessPayload) {
    if (!payload.jti || !(await this.sessions.isAccessActive(payload.jti))) {
      throw new UnauthorizedException({
        statusCode: 401,
        code: 'AUTH_TOKEN_REVOKED',
        message: 'Access token has been revoked',
      });
    }
    const user = await this.prisma.user.findUnique({ where: { id: payload.id } });
    if (!user || user.status !== 'ACTIVE') throw new UnauthorizedException();
    return user;
  }
}
