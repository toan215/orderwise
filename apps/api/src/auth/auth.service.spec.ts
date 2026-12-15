import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcryptjs';
import { AuthService } from './auth.service';
import { SessionService } from './session.service';
import { JwtStrategy } from './jwt.strategy';
import { FakeRedis } from './testing/fake-redis';

const USER = {
  id: 'u1',
  email: 'a@b.c',
  fullName: 'An',
  status: 'ACTIVE',
  passwordHash: bcrypt.hashSync('Secret123!', 4),
  deletedAt: null,
};

function setup() {
  const config = new ConfigService({
    JWT_ACCESS_SECRET: 'access-secret',
    JWT_REFRESH_SECRET: 'refresh-secret',
    JWT_ACCESS_TTL: '900',
    JWT_REFRESH_TTL: '604800',
  });
  const prisma = {
    user: { findUnique: jest.fn(async () => USER) },
  };
  const sessions = new SessionService(new FakeRedis() as never, config);
  const jwt = new JwtService({ secret: 'access-secret' });
  const auth = new AuthService(prisma as never, jwt, config, sessions);
  const strategy = new JwtStrategy(config, prisma as never, sessions);
  return { auth, sessions, strategy, jwt, prisma };
}

describe('AuthService + jti revocation', () => {
  it('login returns tokens and the password hash never leaks', async () => {
    const { auth } = setup();
    const res = await auth.login(USER.email, 'Secret123!');
    expect(res.accessToken).toBeTruthy();
    expect(res.refreshToken).toBeTruthy();
    expect(JSON.stringify(res.user)).not.toContain('passwordHash');
  });

  it('access token stops working immediately after logout (AUTH_TOKEN_REVOKED)', async () => {
    const { auth, strategy, jwt } = setup();
    const { accessToken, refreshToken } = await auth.login(USER.email, 'Secret123!');
    const payload = jwt.verify(accessToken) as never;
    await expect(strategy.validate(payload)).resolves.toBeTruthy();

    await auth.logout(accessToken, refreshToken);
    await expect(strategy.validate(payload)).rejects.toMatchObject({
      response: { code: 'AUTH_TOKEN_REVOKED' },
    });
  });

  it('refresh rotates the pair and revokes the previous access token', async () => {
    const { auth, strategy, jwt } = setup();
    const first = await auth.login(USER.email, 'Secret123!');
    const next = await auth.refresh(first.refreshToken);
    expect(next.refreshToken).not.toBe(first.refreshToken);
    await expect(strategy.validate(jwt.verify(first.accessToken) as never)).rejects.toMatchObject({
      response: { code: 'AUTH_TOKEN_REVOKED' },
    });
    await expect(strategy.validate(jwt.verify(next.accessToken) as never)).resolves.toBeTruthy();
  });

  it('replaying a used refresh token purges all sessions (AUTH_REFRESH_REUSE_DETECTED)', async () => {
    const { auth, strategy, jwt } = setup();
    const first = await auth.login(USER.email, 'Secret123!');
    const second = await auth.refresh(first.refreshToken);

    await expect(auth.refresh(first.refreshToken)).rejects.toMatchObject({
      response: { code: 'AUTH_REFRESH_REUSE_DETECTED' },
    });
    // the legitimately rotated session is gone too
    await expect(strategy.validate(jwt.verify(second.accessToken) as never)).rejects.toMatchObject({
      response: { code: 'AUTH_TOKEN_REVOKED' },
    });
    await expect(auth.refresh(second.refreshToken)).rejects.toMatchObject({
      response: { code: 'AUTH_REFRESH_REUSE_DETECTED' },
    });
  });

  it('rejects a missing or forged refresh token', async () => {
    const { auth } = setup();
    await expect(auth.refresh(undefined)).rejects.toMatchObject({ response: { code: 'AUTH_TOKEN_INVALID' } });
    await expect(auth.refresh('not.a.jwt')).rejects.toMatchObject({ response: { code: 'AUTH_TOKEN_INVALID' } });
  });
});
