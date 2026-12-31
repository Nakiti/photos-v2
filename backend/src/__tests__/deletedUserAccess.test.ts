import { describe, it, expect, vi, beforeEach } from 'vitest';
import jwt from 'jsonwebtoken';

const h = vi.hoisted(() => ({
  findUnique: vi.fn(),
  authenticate: undefined as any,
  handlers: {} as Record<string, any>,
  disconnectSockets: vi.fn(),
  io: { adapter: vi.fn(), in: vi.fn(), serverSideEmit: vi.fn() } as any,
}));

vi.mock('@prisma/client', () => ({ PrismaClient: vi.fn(() => ({ user: { findUnique: h.findUnique } })) }));
vi.mock('socket.io', () => ({
  Server: vi.fn(() => Object.assign(h.io, {
    use: (fn: any) => { h.authenticate = fn; },
    on: (event: string, fn: any) => { h.handlers[event] = fn; },
  })),
}));
vi.mock('@socket.io/redis-adapter', () => ({ createAdapter: vi.fn() }));
vi.mock('ioredis', () => ({ Redis: vi.fn(() => ({ duplicate: vi.fn() })) }));
vi.mock('../../libs/redis.js', () => ({ redisConnection: {}, redis: { incr: vi.fn(), ttl: vi.fn(), expire: vi.fn() } }));

import { redis } from '../../libs/redis.js';
import { disconnectUser, initializeSocket } from '../../libs/socket.manager.js';
import { invalidateUserCache, resolveUser } from '../middleware/auth.middleware.js';
import { deleteAccountRateLimit } from '../middleware/authRateLimit.middleware.js';

const user = (id: string) => ({ id, email: `${id}@x.test` });

beforeEach(() => {
  vi.clearAllMocks();
  h.io.in.mockReturnValue({ disconnectSockets: h.disconnectSockets });
  initializeSocket({} as any);
});

describe('access after account deletion', () => {
  it('rejects a socket whose valid token belongs to a deleted user', async () => {
    const token = jwt.sign({ userId: 'gone' }, process.env['JWT_SECRET']!);
    const connect = () => new Promise<Error | undefined>(next => {
      h.authenticate({ id: 's', handshake: { auth: { token }, headers: {} } }, next);
    });
    h.findUnique.mockResolvedValue(null);
    expect((await connect())?.message).toContain('Authentication error');
    h.findUnique.mockResolvedValue(user('gone'));
    expect(await connect()).toBeUndefined();
  });

  it("closes the user's sockets and tells other instances, which drop their cached user", async () => {
    disconnectUser('a');
    expect(h.io.in).toHaveBeenCalledWith('user:a');
    expect(h.disconnectSockets).toHaveBeenCalledWith(true);
    expect(h.io.serverSideEmit).toHaveBeenCalledWith('user_deleted', 'a');

    h.findUnique.mockResolvedValue(user('a'));
    await resolveUser('a');
    h.findUnique.mockResolvedValue(null);
    expect(await resolveUser('a')).toEqual(user('a')); // cached
    h.handlers['user_deleted']('a');
    expect(await resolveUser('a')).toBeNull();
  });

  it('does not cache a lookup that was running when the user was deleted', async () => {
    let finish: (v: unknown) => void = () => {};
    h.findUnique.mockReturnValueOnce(new Promise(r => { finish = r; }));
    const lookup = resolveUser('b');
    invalidateUserCache('b');
    finish(user('b'));
    await lookup;
    h.findUnique.mockResolvedValue(null);
    expect(await resolveUser('b')).toBeNull();
  });
});

it('limits deletion attempts per user, not per IP', async () => {
  vi.mocked(redis.incr).mockResolvedValue(6);
  vi.mocked(redis.ttl).mockResolvedValue(60);
  const res: any = { setHeader: vi.fn(), status: vi.fn(() => res), json: vi.fn() };
  const next = vi.fn();
  await deleteAccountRateLimit({ ip: '1.1.1.1', user: { id: 'u' } } as any, res, next);
  expect(redis.incr).toHaveBeenCalledWith('delete-account:ratelimit:u');
  expect(res.status).toHaveBeenCalledWith(429);
  expect(next).not.toHaveBeenCalled();
});
