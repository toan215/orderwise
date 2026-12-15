import { ConfigService } from '@nestjs/config';
import { SessionService } from './session.service';
import { FakeRedis } from './testing/fake-redis';

function make() {
  const redis = new FakeRedis();
  const config = new ConfigService({ JWT_ACCESS_TTL: '900', JWT_REFRESH_TTL: '604800' });
  return new SessionService(redis as never, config);
}

describe('SessionService', () => {
  it('activates and revokes an access jti', async () => {
    const s = make();
    await s.register('u1', 'a1', 'r1');
    expect(await s.isAccessActive('a1')).toBe(true);
    await s.revokeAccess('a1');
    expect(await s.isAccessActive('a1')).toBe(false);
  });

  it('refresh jti is single use', async () => {
    const s = make();
    await s.register('u1', 'a1', 'r1');
    expect(await s.consumeRefresh('r1')).toBe('u1');
    expect(await s.consumeRefresh('r1')).toBeNull();
  });

  it('revokeAllForUser purges every access and refresh jti of that user only', async () => {
    const s = make();
    await s.register('u1', 'a1', 'r1');
    await s.register('u1', 'a2', 'r2');
    await s.register('u2', 'a3', 'r3');
    await s.revokeAllForUser('u1');
    expect(await s.isAccessActive('a1')).toBe(false);
    expect(await s.isAccessActive('a2')).toBe(false);
    expect(await s.consumeRefresh('r2')).toBeNull();
    expect(await s.isAccessActive('a3')).toBe(true);
    expect(await s.consumeRefresh('r3')).toBe('u2');
  });
});
