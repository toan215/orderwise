import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';
import { REDIS } from '../redis/redis.module';

/**
 * Redis-backed session store keyed by JWT `jti`.
 *
 *   sess:at:{jti}   -> userId   (access token, TTL = access TTL)
 *   sess:rt:{jti}   -> userId   (refresh token, single use, TTL = refresh TTL)
 *   sess:user:{id}  -> set of "at:{jti}" / "rt:{jti}" so one user can be purged at once
 *
 * A JWT is only honoured while its jti is present here, which gives immediate
 * revocation on logout and lets refresh-token reuse purge every session.
 */
@Injectable()
export class SessionService {
  readonly accessTtlSec: number;
  readonly refreshTtlSec: number;

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    config: ConfigService,
  ) {
    this.accessTtlSec = Number(config.get<string>('JWT_ACCESS_TTL', '900'));
    this.refreshTtlSec = Number(config.get<string>('JWT_REFRESH_TTL', '604800'));
  }

  async register(userId: string, accessJti: string, refreshJti: string): Promise<void> {
    const userKey = `sess:user:${userId}`;
    await this.redis
      .multi()
      .set(`sess:at:${accessJti}`, userId, 'EX', this.accessTtlSec)
      .set(`sess:rt:${refreshJti}`, userId, 'EX', this.refreshTtlSec)
      .sadd(userKey, `at:${accessJti}`, `rt:${refreshJti}`)
      .expire(userKey, this.refreshTtlSec)
      .exec();
  }

  async isAccessActive(jti: string): Promise<boolean> {
    return (await this.redis.exists(`sess:at:${jti}`)) === 1;
  }

  /** Atomically takes a refresh jti (single use). Returns the owner, or null if missing/already used. */
  async consumeRefresh(jti: string): Promise<string | null> {
    return this.redis.getdel(`sess:rt:${jti}`);
  }

  async revokeAccess(jti: string): Promise<void> {
    await this.redis.del(`sess:at:${jti}`);
  }

  async revokeRefresh(jti: string): Promise<void> {
    await this.redis.del(`sess:rt:${jti}`);
  }

  /** Purges every active access/refresh jti of a user (refresh reuse, disabled account). */
  async revokeAllForUser(userId: string): Promise<void> {
    const userKey = `sess:user:${userId}`;
    const members = await this.redis.smembers(userKey);
    const keys = members.map((m) => `sess:${m}`); // m is "at:{jti}" or "rt:{jti}"
    if (keys.length) await this.redis.del(...keys);
    await this.redis.del(userKey);
  }
}
