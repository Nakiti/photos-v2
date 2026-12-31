import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../libs/redis.js', () => ({
  redis: { eval: vi.fn() },
}));

import jwt from 'jsonwebtoken';
import { redis } from '../../libs/redis.js';
import { apiRateLimit } from '../middleware/apiRateLimit.middleware.js';

const mockRedis = redis as any;

function makeReqRes(overrides: any = {}) {
  const req: any = {
    headers: {},
    socket: { remoteAddress: '1.2.3.4' },
    ...overrides,
  };
  const res: any = {
    statusCode: 200,
    headers: {} as Record<string, string>,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: any) {
      this.body = body;
      return this;
    },
    setHeader(name: string, value: string) {
      this.headers[name] = value;
    },
  };
  return { req, res };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('apiRateLimit', () => {
  const keyUsed = () => mockRedis.eval.mock.calls[0][2];
  const bearer = (token: string) => ({ headers: { authorization: `Bearer ${token}` }, ip: '9.9.9.9' });

  it('allows a request under the limit, passing the window length', async () => {
    mockRedis.eval.mockResolvedValue([1, 60]);
    const { req, res } = makeReqRes();
    const next = vi.fn();

    await apiRateLimit(req, res, next);

    expect(next).toHaveBeenCalledOnce();
    expect(mockRedis.eval.mock.calls[0][3]).toBe('60');
    expect(res.statusCode).toBe(200);
  });

  it('returns 429 with Retry-After once the limit is exceeded', async () => {
    mockRedis.eval.mockResolvedValue([301, 42]);
    const { req, res } = makeReqRes();
    const next = vi.fn();

    await apiRateLimit(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(429);
    expect(res.headers['Retry-After']).toBe('42');
    expect(res.body.retryAfterSeconds).toBe(42);
  });

  it('keys by user id when the bearer token is valid', async () => {
    mockRedis.eval.mockResolvedValue([1, 60]);
    const token = jwt.sign({ userId: 'user-123' }, process.env.JWT_SECRET!);
    const { req, res } = makeReqRes(bearer(token));

    await apiRateLimit(req, res, vi.fn());

    expect(keyUsed()).toBe('api:ratelimit:user:user-123');
  });

  it.each([
    ['signed with another secret', () => jwt.sign({ userId: 'victim' }, 'wrong-secret')],
    ['unsigned', () => jwt.sign({ userId: 'victim' }, '', { algorithm: 'none' })],
    ['expired', () => jwt.sign({ userId: 'victim' }, process.env.JWT_SECRET!, { expiresIn: -10 })],
    ['malformed', () => 'garbage'],
    ['missing a user id', () => jwt.sign({ foo: 1 }, process.env.JWT_SECRET!)],
  ])('falls back to IP when the token is %s', async (_name, makeToken) => {
    mockRedis.eval.mockResolvedValue([1, 60]);
    const { req, res } = makeReqRes(bearer(makeToken()));

    await apiRateLimit(req, res, vi.fn());

    expect(keyUsed()).toBe('api:ratelimit:ip:9.9.9.9');
  });

  it('keys by req.ip (trust-proxy-derived) when unauthenticated', async () => {
    mockRedis.eval.mockResolvedValue([1, 60]);
    const { req, res } = makeReqRes({ ip: '9.9.9.9' });

    await apiRateLimit(req, res, vi.fn());

    expect(keyUsed()).toBe('api:ratelimit:ip:9.9.9.9');
  });

  it('fails open (calls next) when Redis throws', async () => {
    mockRedis.eval.mockRejectedValue(new Error('ECONNREFUSED'));
    const { req, res } = makeReqRes();
    const next = vi.fn();

    await apiRateLimit(req, res, next);

    expect(next).toHaveBeenCalledOnce();
    expect(res.statusCode).toBe(200);
  });
});
