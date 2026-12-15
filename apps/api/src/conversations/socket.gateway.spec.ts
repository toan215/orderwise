import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { SocketGateway, readCookie } from './socket.gateway';
import { SessionService } from '../auth/session.service';
import { FakeRedis } from '../auth/testing/fake-redis';

describe('readCookie', () => {
  it('reads a named cookie and ignores others', () => {
    expect(readCookie('a=1; access_token=abc%20d; b=2', 'access_token')).toBe('abc d');
    expect(readCookie('a=1', 'access_token')).toBeUndefined();
    expect(readCookie(undefined, 'x')).toBeUndefined();
  });
});

function setup(memberships: string[]) {
  const config = new ConfigService({ JWT_ACCESS_TTL: '900', JWT_REFRESH_TTL: '604800' });
  const sessions = new SessionService(new FakeRedis() as never, config);
  const jwt = new JwtService({ secret: 's' });
  const prisma = { shopMember: { findMany: jest.fn(async () => memberships.map((shopId) => ({ shopId }))) } };
  const gw = new SocketGateway(jwt, sessions, prisma as never);
  return { gw, sessions, jwt };
}

function client(cookie: string | undefined, shopId?: string) {
  return {
    id: 'sock1',
    data: {} as Record<string, unknown>,
    handshake: { headers: { cookie }, auth: { shopId }, query: {} },
    join: jest.fn(async () => undefined),
    emit: jest.fn(),
    disconnect: jest.fn(),
  };
}

describe('SocketGateway.handleConnection', () => {
  it('rejects a connection without a cookie even when shopId is supplied', async () => {
    const { gw } = setup(['shopA']);
    const c = client(undefined, 'shopA');
    await gw.handleConnection(c as never);
    expect(c.disconnect).toHaveBeenCalledWith(true);
    expect(c.join).not.toHaveBeenCalled();
  });

  it('rejects a user asking for a shop they are not a member of', async () => {
    const { gw, sessions, jwt } = setup(['shopA']);
    await sessions.register('u1', 'a1', 'r1');
    const token = jwt.sign({ id: 'u1' }, { jwtid: 'a1', expiresIn: 900 });
    const c = client(`access_token=${token}`, 'shopB');
    await gw.handleConnection(c as never);
    expect(c.disconnect).toHaveBeenCalledWith(true);
    expect(c.join).not.toHaveBeenCalled();
  });

  it('joins only the requested shop the user belongs to', async () => {
    const { gw, sessions, jwt } = setup(['shopA', 'shopB']);
    await sessions.register('u1', 'a1', 'r1');
    const token = jwt.sign({ id: 'u1' }, { jwtid: 'a1', expiresIn: 900 });
    const c = client(`access_token=${token}`, 'shopA');
    await gw.handleConnection(c as never);
    expect(c.join).toHaveBeenCalledTimes(1);
    expect(c.join).toHaveBeenCalledWith('shop:shopA');
    expect(c.disconnect).not.toHaveBeenCalled();
  });

  it('rejects a valid JWT whose jti was revoked', async () => {
    const { gw, jwt } = setup(['shopA']);
    const token = jwt.sign({ id: 'u1' }, { jwtid: 'never-registered', expiresIn: 900 });
    const c = client(`access_token=${token}`, 'shopA');
    await gw.handleConnection(c as never);
    expect(c.disconnect).toHaveBeenCalledWith(true);
  });
});
