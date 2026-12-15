import {
  OnGatewayConnection,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Server, Socket } from 'socket.io';
import { PrismaService } from '../prisma/prisma.service';
import { SessionService } from '../auth/session.service';
import { ACCESS_COOKIE } from '../auth/auth.cookies';
import type { AccessPayload } from '../auth/auth.service';
import { sanitizeDeep } from '../common/sanitize';

interface SocketAuth {
  userId: string;
  jti: string;
  /** JWT expiry, epoch seconds. */
  exp: number;
}

const SWEEP_INTERVAL_MS = 30_000;

/** Minimal Cookie-header reader (the handshake bypasses express' cookie-parser). */
export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i === -1 || part.slice(0, i).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * Authenticated realtime gateway.
 *
 * A socket must present the same HttpOnly `access_token` cookie as the REST
 * API (sent automatically by the browser on the handshake). The jti must still
 * be active in Redis, and the socket only joins rooms of shops the user is a
 * member of; a client-supplied shopId is a request, never a grant.
 * Cross-origin handshakes are limited by SecureIoAdapter.
 */
@WebSocketGateway()
export class SocketGateway implements OnGatewayConnection, OnModuleInit, OnModuleDestroy {
  @WebSocketServer()
  server!: Server;

  private readonly logger = new Logger(SocketGateway.name);
  private sweeper?: NodeJS.Timeout;

  constructor(
    private readonly jwt: JwtService,
    private readonly sessions: SessionService,
    private readonly prisma: PrismaService,
  ) {}

  onModuleInit() {
    this.sweeper = setInterval(() => void this.sweep(), SWEEP_INTERVAL_MS);
    this.sweeper.unref();
  }

  onModuleDestroy() {
    if (this.sweeper) clearInterval(this.sweeper);
  }

  async handleConnection(client: Socket) {
    try {
      const token = readCookie(client.handshake.headers.cookie, ACCESS_COOKIE);
      if (!token) throw new Error('missing access token');

      const payload = this.jwt.verify<AccessPayload>(token);
      if (!payload.jti || !(await this.sessions.isAccessActive(payload.jti))) {
        throw new Error('token revoked');
      }

      const memberships = await this.prisma.shopMember.findMany({
        where: { userId: payload.id, user: { status: 'ACTIVE' } },
        select: { shopId: true },
      });
      const allowed = memberships.map((m) => m.shopId);

      const requested = (client.handshake.auth?.shopId ?? client.handshake.query?.shopId) as
        | string
        | undefined;
      if (requested && !allowed.includes(requested)) throw new Error('not a member of requested shop');
      const rooms = requested ? [requested] : allowed;
      if (!rooms.length) throw new Error('no shop access');

      client.data.auth = { userId: payload.id, jti: payload.jti, exp: payload.exp ?? 0 } satisfies SocketAuth;
      for (const shopId of rooms) await client.join(`shop:${shopId}`);
      this.logger.log(`socket connected: user=${payload.id} shops=${rooms.length} id=${client.id}`);
    } catch (e) {
      this.logger.warn(`socket rejected: ${(e as Error).message} id=${client.id}`);
      client.emit('auth:error', { code: 'UNAUTHORIZED' });
      client.disconnect(true);
    }
  }

  /** Drops sockets whose token expired or was revoked (logout, refresh reuse). */
  private async sweep() {
    if (!this.server?.sockets) return;
    const now = Math.floor(Date.now() / 1000);
    for (const client of this.server.sockets.sockets.values()) {
      const auth = client.data?.auth as SocketAuth | undefined;
      if (!auth) continue;
      try {
        if (auth.exp && auth.exp <= now) {
          client.emit('auth:error', { code: 'TOKEN_EXPIRED' });
          client.disconnect(true);
        } else if (!(await this.sessions.isAccessActive(auth.jti))) {
          client.emit('auth:error', { code: 'AUTH_TOKEN_REVOKED' });
          client.disconnect(true);
        }
      } catch (e) {
        this.logger.warn(`socket sweep failed: ${(e as Error).message}`);
      }
    }
  }

  /** Broadcast to a shop's admin clients (new message / order / notification). */
  emitToShop(shopId: string, event: string, payload: unknown) {
    this.server.to(`shop:${shopId}`).emit(event, sanitizeDeep(payload));
  }
}
