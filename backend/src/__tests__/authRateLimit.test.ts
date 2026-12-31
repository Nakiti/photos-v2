import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../libs/redis.js', () => ({
  redis: { eval: vi.fn() },
}));

import { redis } from '../../libs/redis.js';
import { authRateLimit } from '../middleware/authRateLimit.middleware.js';

const mockRedis = redis as any;

function makeReqRes(overrides: any = {}) {
  const req: any = {
    headers: {},
    ip: '1.2.3.4',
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

describe('authRateLimit', () => {
  const keysUsed = () => mockRedis.eval.mock.calls.map((call: any[]) => call[2]);

  it('allows a request under the limits, passing the window length', async () => {
    mockRedis.eval.mockResolvedValue([1, 900]);
    const { req, res } = makeReqRes();
    const next = vi.fn();

    await authRateLimit('register')(req, res, next);

    expect(next).toHaveBeenCalledOnce();
    expect(mockRedis.eval.mock.calls[0][3]).toBe(String(15 * 60));
    expect(res.statusCode).toBe(200);
  });

  it('keys by req.ip (trust-proxy-derived), not the raw X-Forwarded-For header', async () => {
    mockRedis.eval.mockResolvedValue([1, 900]);
    // A spoofed header must be ignored; req.ip is what Express derives via trust proxy.
    const { req, res } = makeReqRes({ ip: '9.9.9.9', headers: { 'x-forwarded-for': '6.6.6.6' } });

    await authRateLimit('refresh')(req, res, vi.fn());

    expect(keysUsed()).toEqual(['auth:ratelimit:refresh:ip:9.9.9.9']);
  });

  it('hashes the email in keys, ignoring its case', async () => {
    mockRedis.eval.mockResolvedValue([1, 900]);
    for (const email of ['A@Example.com', 'a@example.com']) {
      const { req, res } = makeReqRes({ body: { email } });
      await authRateLimit('forgot')(req, res, vi.fn());
    }

    const [ip1, email1, ip2, email2] = keysUsed();
    expect(ip1).toBe(ip2);
    expect(email1).toMatch(/^auth:ratelimit:forgot:email:[0-9a-f]{64}$/);
    expect(email1).toBe(email2);
  });

  it.each([undefined, {}, { email: ['a@example.com'] }])('still applies the per-IP limit to body %j', async (body) => {
    mockRedis.eval.mockResolvedValue([1, 900]);
    const { req, res } = makeReqRes({ body });
    const next = vi.fn();

    await authRateLimit('login')(req, res, next);

    expect(keysUsed()).toEqual(['auth:ratelimit:login:ip:1.2.3.4']);
    expect(next).toHaveBeenCalledOnce();
  });

  it('returns 429 with Retry-After over the per-IP cap, without using up the per-email limit', async () => {
    mockRedis.eval.mockResolvedValue([100_000, 300]);
    const { req, res } = makeReqRes({ body: { email: 'a@example.com' } });
    const next = vi.fn();

    await authRateLimit('forgot')(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(mockRedis.eval).toHaveBeenCalledTimes(1);
    expect(res.statusCode).toBe(429);
    expect(res.headers['Retry-After']).toBe('300');
    expect(res.body.retryAfterSeconds).toBe(300);
  });

  it('fails CLOSED (503) when Redis throws — does not call next', async () => {
    mockRedis.eval.mockRejectedValue(new Error('ECONNREFUSED'));
    const { req, res } = makeReqRes();
    const next = vi.fn();

    await authRateLimit('login')(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(503);
  });
});
