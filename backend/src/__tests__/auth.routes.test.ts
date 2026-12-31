import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ log: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

vi.mock('@prisma/client', () => {
  const instance = { user: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() } };
  return { PrismaClient: vi.fn(() => instance) };
});
vi.mock('../../libs/redis.js', async () => ({
  redis: (await import('./fakeRedis.js')).createFakeRedis(),
}));
vi.mock('../../libs/email.js', () => ({ sendPasswordResetEmail: vi.fn() }));
vi.mock('../../libs/logger.js', () => ({ createLogger: () => h.log }));

import express from 'express';
import request from 'supertest';
import { serve } from './testServer.js';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';
import { redis } from '../../libs/redis.js';
import { sendPasswordResetEmail } from '../../libs/email.js';
import authRoutes from '../api/auth/auth.routes.js';

const db = (new PrismaClient() as any).user;
const store = redis as any;
const sendEmail = sendPasswordResetEmail as any;

const app = express();
const server = serve(app);
app.set('trust proxy', 1);
app.use(express.json());
app.use(authRoutes);
app.use((_err: any, _req: any, res: any, _next: any) => res.status(500).json({ message: 'Internal server error' }));

const post = (path: string, body: object, ip = '10.0.0.1') =>
  request(server).post(path).set('X-Forwarded-For', ip).send(body);

const PASSWORD = 'NewPassw0rd';
const forgot = (email: string, ip?: string) => post('/forgot-password', { email }, ip);
const reset = (email: string, code: string, ip?: string) =>
  post('/reset-password', { email, code, newPassword: PASSWORD }, ip);

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const requestCode = async (email: string, ip?: string): Promise<string> => {
  await forgot(email, ip).expect(200);
  await settle();
  return sendEmail.mock.calls.at(-1)[1];
};
const wrong = (code: string) => (code === '111111' ? '222222' : '111111');

// Like MySQL's collation, lookups by email ignore case.
const password = bcrypt.hashSync('OldPassw0rd', 4);
const users = [
  { id: 'alice', email: 'Alice@Example.com', password },
  { id: 'bob', email: 'bob@example.com', password },
];

beforeEach(async () => {
  vi.clearAllMocks();
  await store.flushall();
  sendEmail.mockResolvedValue(undefined);
  db.findUnique.mockImplementation(async ({ where }: any) =>
    users.find((u) => u.email.toLowerCase() === where.email?.toLowerCase()) ?? null);
  db.update.mockResolvedValue({});
});

describe('password reset', () => {
  it('resets the password with the right email and code, whatever the email case', async () => {
    const code = await requestCode('ALICE@example.com');
    await reset('alice@EXAMPLE.com', code).expect(200);

    expect(db.update).toHaveBeenCalledTimes(1);
    const { where, data } = db.update.mock.calls[0][0];
    expect(where).toEqual({ id: 'alice' });
    expect(await bcrypt.compare(PASSWORD, data.password)).toBe(true);
  });

  it('requires the email', async () => {
    await post('/reset-password', { code: '123456', newPassword: PASSWORD }).expect(400);
  });

  it("does not accept one user's code for another user", async () => {
    const aliceCode = await requestCode('alice@example.com');
    let bobCode = await requestCode('bob@example.com');
    while (bobCode === aliceCode) bobCode = await requestCode('bob@example.com');

    await reset('bob@example.com', aliceCode).expect(400);
    await reset('nobody@example.com', aliceCode).expect(400);
    expect(db.update).not.toHaveBeenCalled();
    await reset('alice@example.com', aliceCode).expect(200);
  });

  it('accepts a code once, even for concurrent requests', async () => {
    const code = await requestCode('alice@example.com');
    const results = await Promise.all([1, 2, 3, 4].map(() => reset('alice@example.com', code)));

    expect(results.map((r) => r.status).sort()).toEqual([200, 400, 400, 400]);
    expect(db.update).toHaveBeenCalledTimes(1);
    await reset('alice@example.com', code).expect(400);
  });

  it('still accepts the code after 4 wrong attempts', async () => {
    const code = await requestCode('alice@example.com');
    for (let i = 0; i < 4; i++) await reset('alice@example.com', wrong(code)).expect(400);
    await reset('alice@example.com', code).expect(200);
  });

  it('invalidates the code after 5 wrong attempts, from any mix of IPs', async () => {
    const code = await requestCode('alice@example.com');
    await Promise.all([1, 2, 3, 4, 5].map((n) => reset('alice@example.com', wrong(code), `10.0.1.${n}`).expect(400)));
    await reset('alice@example.com', code).expect(400);
    expect(db.update).not.toHaveBeenCalled();
  });

  it('a new code replaces the old one and starts with fresh attempts', async () => {
    const first = await requestCode('alice@example.com');
    for (let i = 0; i < 5; i++) await reset('alice@example.com', wrong(first)).expect(400);
    let second = await requestCode('alice@example.com');
    if (second === first) second = await requestCode('alice@example.com');

    await reset('alice@example.com', first).expect(400);
    await reset('alice@example.com', second).expect(200);
  });

  it('stores neither the code nor the email in Redis, and sets a 10 minute expiry', async () => {
    const code = await requestCode('alice@example.com');
    const keys: string[] = await store.keys('*');
    expect(keys.join()).not.toContain('alice');
    const resetKeys = keys.filter((k) => k.startsWith('pr:'));
    expect(resetKeys).toHaveLength(1);
    expect(await store.hget(resetKeys[0], 'codeHash')).not.toContain(code);
    const ttl = await store.ttl(resetKeys[0]);
    expect(ttl).toBeGreaterThan(590);
    expect(ttl).toBeLessThanOrEqual(600);
  });
});

describe('forgot-password does not reveal registered emails', () => {
  it('responds identically when sending fails, and logs it without the code or address', async () => {
    sendEmail.mockImplementation(async (to: string, code: string) => {
      throw Object.assign(new Error(`550 <${to}> rejected ${code}`), {
        code: 'EENVELOPE', responseCode: 550, rejected: [to], response: `550 ${to}`,
      });
    });

    const known = await forgot('alice@example.com');
    const unknown = await forgot('nobody@example.com');
    await settle();

    expect(known.status).toBe(200);
    expect([known.status, known.body]).toEqual([unknown.status, unknown.body]);
    expect(sendEmail).toHaveBeenCalledTimes(1);

    expect(h.log.error).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(h.log.error.mock.calls);
    expect(logged).toContain('EENVELOPE');
    expect(logged.toLowerCase()).not.toContain('alice@example.com');
    expect(logged).not.toContain(sendEmail.mock.calls[0][1]);
  });

  it('does not wait for the email to be sent', async () => {
    sendEmail.mockReturnValue(new Promise(() => {}));
    await forgot('alice@example.com').timeout(1000).expect(200);
  });

  it('rate limits registered and unknown emails alike', async () => {
    for (const email of ['alice@example.com', 'nobody@example.com']) {
      for (let i = 0; i < 5; i++) await forgot(email).expect(200);
      await forgot(email.toUpperCase(), '10.9.9.9').expect(429);
    }
  });
});

describe('rate limit buckets', () => {
  const login = (email: string, ip?: string) => post('/login', { email, password: 'x' }, ip);

  it('one person failing to log in does not block others on the same IP, or other actions', async () => {
    for (let i = 0; i < 10; i++) await login('alice@example.com').expect(401);
    const blocked = await login('ALICE@example.com').expect(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);

    await login('nobody@example.com').expect(401);
    await post('/refresh', { refreshToken: 'nope' }).expect(401);
    await forgot('alice@example.com').expect(200);
  });

  it('lets a room of people sign up and refresh from one IP', async () => {
    db.create.mockImplementation(async ({ data }: any) => ({ id: data.handle, ...data }));
    const statuses = await Promise.all(Array.from({ length: 40 }, async (_, i) => {
      const res = await post('/register', { email: `u${i}@example.com`, password: PASSWORD, handle: `user${i}` });
      const refreshed = await post('/refresh', { refreshToken: res.body.refreshToken });
      return [res.status, refreshed.status];
    }));
    // The mocked user lookup is by email only, so a valid refresh token gives 401 here
    expect(statuses.every(([registered, refreshed]) => registered === 201 && refreshed !== 429)).toBe(true);
  }, 30_000);
});

describe('register', () => {
  const body = { email: 'New@Example.com', password: PASSWORD, handle: 'newbie' };
  const duplicate = (target: string | string[]) =>
    Object.assign(new Error('Unique constraint failed'), { code: 'P2002', meta: { modelName: 'User', target } });

  it.each([
    ['User_handle_key', 'Handle already exists'],
    ['User_email_key', 'Email already exists'],
    [['handle'], 'Handle already exists'],
    [['email'], 'Email already exists'],
  ])('returns 409 for a duplicate on %s', async (target, message) => {
    db.create.mockRejectedValue(duplicate(target));
    const res = await post('/register', body).expect(409);
    expect(res.body.message).toBe(message);
  });

  it('stores the email in lower case', async () => {
    db.create.mockImplementation(async ({ data }: any) => ({ id: 'n', email: data.email }));
    await post('/register', body).expect(201);
    expect(db.create.mock.calls[0][0].data.email).toBe('new@example.com');
  });
});

describe('login response', () => {
  it.each([
    ['https://test-bucket.s3.us-east-1.amazonaws.com/avatars/a.jpg', 'https://cdn.test.com/avatars/a.jpg'],
    [null, null],
  ])('includes handle and avatarUrl (%s)', async (avatarUrl, expected) => {
    db.findUnique.mockResolvedValue({ ...users[0], handle: 'alice', avatarUrl });
    const res = await post('/login', { email: 'alice@example.com', password: 'OldPassw0rd' }).expect(200);
    expect(res.body.user).toMatchObject({ handle: 'alice', avatarUrl: expected });
    expect(res.body.user).not.toHaveProperty('password');
  });
});

describe('refresh token rotation', () => {
  it('lets only one of several parallel requests use a token', async () => {
    db.findUnique.mockImplementation(async ({ where }: any) =>
      users.find((u) => u.id === where.id || u.email === where.email) ?? null);
    const login = await post('/login', { email: 'bob@example.com', password: 'OldPassw0rd' }).expect(200);
    const results = await Promise.all(
      Array.from({ length: 5 }, () => post('/refresh', { refreshToken: login.body.refreshToken })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 401, 401, 401, 401]);
    const winner = results.find((r) => r.status === 200)!;
    await post('/refresh', { refreshToken: winner.body.refreshToken }).expect(200);
  });
});
