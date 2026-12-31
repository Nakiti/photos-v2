import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({
  db: {
    photo: { findUnique: vi.fn(), create: vi.fn() },
    gallery: { findUnique: vi.fn(), update: vi.fn() },
    membership: { findFirst: vi.fn() },
    tag: { findMany: vi.fn() },
    photoTag: { createMany: vi.fn() },
    user: { findUnique: vi.fn() },
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
  } as any,
  store: new Map<string, string>(),
  redisSet: vi.fn(),
  send: vi.fn(),
  record: vi.fn(),
  checkLimit: vi.fn(),
  broadcast: vi.fn(),
  signed: 0,
}));

vi.mock('@prisma/client', () => ({ PrismaClient: vi.fn(() => m.db) }));
vi.mock('../../libs/redis.js', () => ({
  redis: { get: vi.fn(async (k: string) => m.store.get(k) ?? null), set: m.redisSet },
}));
vi.mock('../../libs/s3.js', () => ({ s3Client: { send: m.send } }));
vi.mock('../../libs/media.js', () => ({ buildMediaUrl: (k: string) => `https://cdn.test/${k}` }));
vi.mock('../../libs/queue.js', () => ({ photoQueue: { add: vi.fn() } }));
vi.mock('../../libs/socket.manager.js', () => ({
  broadcastNewPhoto: m.broadcast, broadcastPhotoDeleted: vi.fn(), broadcastPhotoUpdated: vi.fn(),
}));
vi.mock('../../libs/rateLimiter.js', () => ({ checkAndRecordUpload: m.record, checkUploadLimit: m.checkLimit }));
vi.mock('../api/notifications/notifications.service.js', () => ({
  smartThrottleNewPhoto: vi.fn().mockResolvedValue(undefined),
  createNotificationRecord: vi.fn(), sendPushNotifications: vi.fn(),
}));
vi.mock('../api/galleries/galleries.service.js', () => ({ getGalleryDetails: vi.fn().mockResolvedValue({ id: 'g1' }) }));
vi.mock('../api/galleries/members/members.service.js', () => ({}));
vi.mock('../middleware/auth.middleware.js', () => ({ isAuthenticated: vi.fn((_q: any, _s: any, n: any) => n()) }));
vi.mock('../api/galleries/photos/photoTags/photoTags.routes.js', async () => ({
  default: (await import('express')).Router(),
}));
vi.mock('@aws-sdk/client-s3', () => {
  const cmd = (type: string) => vi.fn((input: any) => ({ type, input }));
  return { PutObjectCommand: cmd('put'), DeleteObjectsCommand: cmd('delete'), HeadObjectCommand: cmd('head') };
});
vi.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: vi.fn(async (_c: any, c: any, o: any) => `https://s3.test/${c.input.Key}?n=${++m.signed}&exp=${o.expiresIn}`),
}));

import { confirmUploadedPhoto, createPresignedUploadUrls } from '../api/galleries/photos/photos.service.js';
import { checkPresignRateLimit, confirmPhotoUpload } from '../api/galleries/photos/photos.controller.js';
import { confirmBodySchema } from '../api/galleries/photos/photos.validation.js';
import router from '../api/galleries/photos/photos.routes.js';
import { checkUploadRateLimit } from '../middleware/rateLimiter.middleware.js';

const file = (n: number) => `${String(n).repeat(8)}-1111-4111-8111-111111111111.jpg`;
const full = (n = 1, g = 'g1', u = 'u1') => `photos/${g}/${u}/${file(n)}`;
const thumb = (n = 1, g = 'g1', u = 'u1') => `thumbnails/${g}/${u}/${file(n)}`;
const row = (over: any = {}) => ({
  id: 'p1', galleryId: 'g1', uploaderId: 'u1', s3Key: full(), thumbnailKey: thumb(),
  s3Url: 'x', thumbnailUrl: 'x', visible: 'VISIBLE', createdAt: new Date(0), deletedAt: null, ...over,
});
/** Rows returned by the s3Key lookup and by the clientId lookup. */
const lookups = (byKey: any, byClient: any = null) =>
  m.db.photo.findUnique.mockImplementation(async ({ where }: any) => (where.s3Key ? byKey : byClient));
const deletedKeys = () =>
  m.send.mock.calls.map(c => c[0]).filter(c => c.type === 'delete').flatMap(c => c.input.Delete.Objects.map((o: any) => o.Key));
const sizes = (map: Record<string, number | null>) =>
  m.send.mockImplementation(async (c: any) => {
    if (c.type !== 'head') return {};
    const size = c.input.Key in map ? map[c.input.Key] : 1000;
    if (size === null) throw Object.assign(new Error('nf'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } });
    return { ContentLength: size };
  });
const confirm = (n = 1, clientId?: string) => confirmUploadedPhoto('u1', 'g1', full(n), thumb(n), [], clientId);
const makeRes = () => {
  const res: any = { statusCode: 200, setHeader: vi.fn() };
  res.status = (c: number) => { res.statusCode = c; return res; };
  res.json = (b: any) => { res.body = b; return res; };
  return res;
};

beforeEach(() => {
  vi.clearAllMocks();
  m.store.clear();
  m.redisSet.mockImplementation(async (k: string, v: string) => { m.store.set(k, v); return 'OK'; });
  m.db.$transaction.mockReset().mockImplementation((fn: any) => fn(m.db));
  m.db.photo.create.mockImplementation(async ({ data }: any) => row(data));
  m.db.membership.findFirst.mockResolvedValue({ id: 'm1' });
  m.record.mockResolvedValue({ allowed: true, currentCount: 1, limit: 200 });
  m.checkLimit.mockResolvedValue({ allowed: false, currentCount: 200, limit: 200 });
  lookups(null);
  sizes({});
});

describe('upload key ownership', () => {
  it.each([
    ['another gallery', full(1, 'g2'), thumb(1, 'g2')],
    ['another user', full(1, 'g1', 'u2'), thumb(1, 'g1', 'u2')],
    ['a thumbnail of another upload', full(1), thumb(2)],
    ['a thumbnail in another gallery', full(1), thumb(1, 'g2')],
    ['a malformed file name', 'photos/g1/u1/x.jpg', 'thumbnails/g1/u1/x.jpg'],
    ['the pre-ownership key format', `photos/g1/${file(1)}`, `thumbnails/g1/${file(1)}`],
  ])('rejects keys for %s without touching the DB or S3', async (_n, k, t) => {
    await expect(confirmUploadedPhoto('u1', 'g1', k, t)).rejects.toMatchObject({ status: 400, code: 'INVALID_UPLOAD_KEY' });
    expect(m.db.photo.findUnique).not.toHaveBeenCalled();
    expect(m.send).not.toHaveBeenCalled();
  });

  it('accepts the keys presign issued and derives the URLs from them', async () => {
    const p = await createPresignedUploadUrls('g1', 'image/jpeg', 'u1', 'c1');
    await confirmUploadedPhoto('u1', 'g1', p.full.s3Key, p.thumb.s3Key, [], 'c1');
    expect(m.db.photo.create.mock.calls[0][0].data).toMatchObject({
      s3Key: p.full.s3Key, s3Url: p.full.finalUrl, thumbnailUrl: p.thumb.finalUrl, clientId: 'c1',
    });
  });

  it('still validates the body the current app sends, and one without URLs', () => {
    const body = { s3Key: full(), thumbnailKey: thumb(), tagIds: [], clientId: 'c1' };
    expect(confirmBodySchema.safeParse({ body: { ...body, s3Url: 'https://a/b', thumbnailUrl: 'https://a/c' } }).success).toBe(true);
    expect(confirmBodySchema.safeParse({ body }).success).toBe(true);
  });
});

describe('presign cache', () => {
  it('reuses URLs for the same user, gallery and clientId only', async () => {
    const a = await createPresignedUploadUrls('g1', 'image/jpeg', 'u1', 'c1');
    expect(await createPresignedUploadUrls('g1', 'image/jpeg', 'u1', 'c1')).toEqual(a);
    const otherUser = await createPresignedUploadUrls('g1', 'image/jpeg', 'u2', 'c1');
    const otherGallery = await createPresignedUploadUrls('g2', 'image/jpeg', 'u1', 'c1');
    expect(new Set([a, otherUser, otherGallery].map(x => x.full.s3Key)).size).toBe(3);
  });

  it('checks membership before the cache', async () => {
    await createPresignedUploadUrls('g1', 'image/jpeg', 'u1', 'c1');
    m.db.membership.findFirst.mockResolvedValue(null);
    await expect(createPresignedUploadUrls('g1', 'image/jpeg', 'u1', 'c1')).rejects.toThrow('Forbidden');
  });

  it('expires cached URLs well before the URLs themselves', async () => {
    const p = await createPresignedUploadUrls('g1', 'image/jpeg', 'u1', 'c1');
    const urlTtl = Number(new URL(p.full.presignedUrl).searchParams.get('exp'));
    expect(urlTtl - m.redisSet.mock.calls[0][3]).toBeGreaterThanOrEqual(600);
  });
});

describe('object verification', () => {
  it.each([['full image', full()], ['thumbnail', thumb()]])('rejects a confirm when the %s is missing', async (_n, key) => {
    sizes({ [key]: null });
    await expect(confirm()).rejects.toMatchObject({ status: 409, code: 'UPLOAD_NOT_FOUND' });
    expect(m.record).not.toHaveBeenCalled();
    expect(m.db.photo.create).not.toHaveBeenCalled();
  });

  it('rejects and cleans up an image over 50 MB', async () => {
    sizes({ [full()]: 50 * 1024 * 1024 + 1 });
    await expect(confirm()).rejects.toMatchObject({ status: 413, code: 'UPLOAD_TOO_LARGE' });
    expect(deletedKeys()).toEqual([full(), thumb()]);
    expect(m.db.photo.create).not.toHaveBeenCalled();
  });

  it('does not report an S3 outage as a missing upload', async () => {
    m.send.mockRejectedValue(new Error('s3 down'));
    await expect(confirm()).rejects.toThrow('s3 down');
  });
});

describe('retried confirms', () => {
  it('returns the existing photo for the same s3Key and keeps its objects', async () => {
    lookups(row());
    const p: any = await confirm(1, 'c1');
    expect(p.id).toBe('p1');
    expect(p).not.toHaveProperty('deletedAt');
    expect(m.record).not.toHaveBeenCalled();
    expect(m.send).not.toHaveBeenCalled();
  });

  it('returns the existing photo for a known clientId and deletes only the new objects', async () => {
    lookups(null, row());
    expect((await confirm(2, 'c1')).id).toBe('p1');
    expect(deletedKeys()).toEqual([full(2), thumb(2)]);
    expect(m.db.photo.create).not.toHaveBeenCalled();
  });

  it('does not report a deleted photo as a success', async () => {
    lookups(row({ deletedAt: new Date() }));
    await expect(confirm()).rejects.toMatchObject({ status: 410, code: 'PHOTO_DELETED' });
  });

  it("does not return another gallery's photo", async () => {
    lookups(null, row({ galleryId: 'g2' }));
    await expect(confirm(2, 'c1')).rejects.toMatchObject({ status: 409, code: 'UPLOAD_CONFLICT' });
  });
});

describe('failed transactions', () => {
  const p2002 = Object.assign(new Error('dup'), { code: 'P2002' });

  it('cleans up when the photo was definitely not saved', async () => {
    m.db.$transaction.mockRejectedValue(new Error('db'));
    await expect(confirm()).rejects.toThrow('db');
    expect(deletedKeys()).toEqual([full(), thumb()]);
  });

  it('returns and broadcasts the photo when the commit succeeded but its response was lost', async () => {
    m.db.$transaction.mockImplementation(async () => { lookups(row()); throw new Error('conn lost'); });
    expect((await confirm()).id).toBe('p1');
    expect(deletedKeys()).toEqual([]);
    expect(m.broadcast).toHaveBeenCalledOnce();
  });

  it('keeps the objects when the outcome cannot be determined', async () => {
    m.db.$transaction.mockImplementation(async () => {
      m.db.photo.findUnique.mockRejectedValue(new Error('still down'));
      throw new Error('conn lost');
    });
    await expect(confirm()).rejects.toThrow('conn lost');
    expect(deletedKeys()).toEqual([]);
  });

  it('returns the winner of a concurrent confirm with the same clientId', async () => {
    m.db.$transaction.mockImplementation(async () => { lookups(null, row()); throw p2002; });
    expect((await confirm(2, 'c1')).id).toBe('p1');
    expect(deletedKeys()).toEqual([full(2), thumb(2)]);
    expect(m.broadcast).not.toHaveBeenCalled();
  });
});

describe('concurrent confirms', () => {
  it('locks the gallery before inserting the photo', async () => {
    await confirm();
    const at = (fn: any) => fn.mock.invocationCallOrder[0];
    expect(m.db.$queryRaw.mock.calls[0][0].join('?')).toMatch(/FROM Gallery WHERE id = \? FOR UPDATE/);
    expect(at(m.db.$queryRaw)).toBeLessThan(at(m.db.photo.create));
    expect(at(m.db.photo.create)).toBeLessThan(at(m.db.gallery.update));
  });

  it('retries a deadlock without counting the upload twice or deleting its files', async () => {
    m.db.$transaction.mockRejectedValueOnce(Object.assign(new Error('deadlock'), { code: 'P2034' }));
    await confirm();
    expect(m.db.$transaction).toHaveBeenCalledTimes(2);
    expect(m.record).toHaveBeenCalledOnce();
    expect(m.broadcast).toHaveBeenCalledOnce();
    expect(deletedKeys()).toEqual([]);
  });
});

describe('rate limiting and HTTP mapping', () => {
  const handlers = (path: string) =>
    (router as any).stack.find((l: any) => l.route?.path === path).route.stack.map((l: any) => l.handle);

  it('does not put the early rate limit check in front of confirm', () => {
    expect(handlers('/confirm')).not.toContain(checkUploadRateLimit);
    expect(handlers('/confirm')).toHaveLength(2);
    expect(handlers('/presign')).toContain(checkPresignRateLimit);
  });

  const presign = async (clientId?: string) => {
    const res = makeRes(); const next = vi.fn();
    await checkPresignRateLimit({ user: { id: 'u1' }, params: { galleryId: 'g1' }, body: { clientId } } as any, res, next);
    return { res, next };
  };

  it('lets a retry of a confirmed upload presign while over the limit', async () => {
    lookups(null, { galleryId: 'g1' });
    expect((await presign('c1')).next).toHaveBeenCalledOnce();
  });

  it('still limits new uploads at presign', async () => {
    for (const id of ['c1', undefined]) {
      const { res, next } = await presign(id);
      expect(res.statusCode).toBe(429);
      expect(next).not.toHaveBeenCalled();
    }
  });

  const post = async (body: any) => {
    const res = makeRes();
    await confirmPhotoUpload({ user: { id: 'u1' }, params: { galleryId: 'g1' }, body, log: { error: vi.fn() } } as any, res);
    return res;
  };

  it('maps outcomes to status and code', async () => {
    const body = { s3Key: full(), thumbnailKey: thumb(), clientId: 'c1' };
    expect((await post(body)).statusCode).toBe(201);
    expect(await post({ ...body, thumbnailKey: thumb(2) })).toMatchObject({ statusCode: 400, body: { code: 'INVALID_UPLOAD_KEY' } });
    m.record.mockResolvedValue({ allowed: false, currentCount: 200, limit: 200 });
    expect(await post(body)).toMatchObject({ statusCode: 429, body: { limit: 200, currentCount: 200 } });
  });
});
