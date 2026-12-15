import type { CookieOptions, Response } from 'express';
import type { ConfigService } from '@nestjs/config';

export const ACCESS_COOKIE = 'access_token';
export const REFRESH_COOKIE = 'refresh_token';

/** The refresh cookie is only ever sent to the auth endpoints. */
const REFRESH_PATH = '/api/auth';

function secureFlag(config: ConfigService): boolean {
  const explicit = config.get<string>('COOKIE_SECURE');
  if (explicit !== undefined && explicit !== '') return explicit === 'true';
  return config.get<string>('NODE_ENV') === 'production';
}

function base(config: ConfigService): CookieOptions {
  return { httpOnly: true, secure: secureFlag(config), sameSite: 'strict' };
}

export function setAuthCookies(
  res: Response,
  config: ConfigService,
  tokens: { accessToken: string; refreshToken: string },
): void {
  const accessTtl = Number(config.get<string>('JWT_ACCESS_TTL', '900'));
  const refreshTtl = Number(config.get<string>('JWT_REFRESH_TTL', '604800'));
  res.cookie(ACCESS_COOKIE, tokens.accessToken, {
    ...base(config),
    path: '/',
    maxAge: accessTtl * 1000,
  });
  res.cookie(REFRESH_COOKIE, tokens.refreshToken, {
    ...base(config),
    path: REFRESH_PATH,
    maxAge: refreshTtl * 1000,
  });
}

export function clearAuthCookies(res: Response, config: ConfigService): void {
  res.clearCookie(ACCESS_COOKIE, { ...base(config), path: '/' });
  res.clearCookie(REFRESH_COOKIE, { ...base(config), path: REFRESH_PATH });
}
