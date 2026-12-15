import type { ConfigService } from '@nestjs/config';

/**
 * Allowed browser origins, from CORS_ORIGIN (comma separated).
 * Never reflects arbitrary origins: credentials (cookies) are enabled, so a
 * wildcard or `origin: true` would let any site make authenticated calls.
 */
export function getCorsOrigins(config: ConfigService): string[] {
  const raw = config.get<string>('CORS_ORIGIN', 'http://localhost:3000');
  return raw
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
}
