import { Global, Module, OnApplicationShutdown, Inject } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

export const REDIS = Symbol('REDIS');

/**
 * Shared Redis client for session (jti) storage and other short-lived state.
 * BullMQ keeps its own connections (see ai.workers.ts); this one is for
 * request-path lookups, so it fails fast instead of queueing forever.
 */
@Global()
@Module({
  providers: [
    {
      provide: REDIS,
      inject: [ConfigService],
      useFactory: (config: ConfigService): Redis => {
        const url = config.get<string>('REDIS_URL', '');
        const opts = { maxRetriesPerRequest: 1 };
        return url
          ? new Redis(url, opts)
          : new Redis({
              host: config.get<string>('REDIS_HOST', 'localhost'),
              port: Number(config.get<string>('REDIS_PORT', '6379')),
              ...opts,
            });
      },
    },
  ],
  exports: [REDIS],
})
export class RedisModule implements OnApplicationShutdown {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  async onApplicationShutdown() {
    await this.redis.quit().catch(() => undefined);
  }
}
