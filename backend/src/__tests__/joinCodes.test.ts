import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { serve } from './testServer.js';

vi.mock('@prisma/client', async (importOriginal) => {
  const model = () => ({
    findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), count: vi.fn(),
    update: vi.fn(), updateMany: vi.fn(), upsert: vi.fn(),
  });
  const instance: any = {
    gallery: model(), membership: model(), community: model(), communityMembership: model(),
    $transaction: vi.fn((fn: any) => fn(instance)),
    $queryRaw: vi.fn(),
  };
  const { Prisma } = await importOriginal<typeof import('@prisma/client')>();
  return { Prisma, PrismaClient: vi.fn(() => instance) };
});
vi.mock('../../libs/redis.js', async () => ({ redis: (await import('./fakeRedis.js')).createFakeRedis() }));
vi.mock('../../libs/queue.js', () => ({ photoQueue: { addBulk: vi.fn() } }));
vi.mock('../../libs/socket.manager.js', () => ({ broadcastGalleryUpdated: vi.fn(), removeUserFromGalleryRoom: vi.fn() }));
vi.mock('../middleware/auth.middleware.js', () => ({
  isAuthenticated: (req: any, res: any, next: any) => {
    if (!req.headers['x-user']) return res.status(401).json({ message: 'Unauthorized' });
    req.user = { id: req.headers['x-user'] };
    next();
  },
}));

import { Prisma, PrismaClient } from '@prisma/client';
import { redis } from '../../libs/redis.js';
import { generateJoinCode, isJoinCode, normalizeJoinCode } from '../../libs/joinCode.js';
import joinRoutes from '../api/join/join.routes.js';
import { ensureJoinCode } from '../api/join/join.service.js';
import { getShareLink as getGalleryShareLink, searchGalleries } from '../api/galleries/galleries.controller.js';
import { getShareLink as getGroupShareLink } from '../api/groups/groups.controller.js';
import { isAuthenticated } from '../middleware/auth.middleware.js';

const db = new PrismaClient() as any;
const GALLERY = '11111111-1111-4111-8111-111111111111';
const GROUP = '22222222-2222-4222-8222-222222222222';

type Row = { id: string; joinCode: string | null; name: string; iconUrl: string | null; ownerId: string; members: string[] };
let gallery: Row;
let group: Row;

const app = express();
const server = serve(app);
app.use(express.json());
app.use('/join', joinRoutes);
app.get('/galleries/search', isAuthenticated, searchGalleries);
app.get('/galleries/:galleryId/share-link', isAuthenticated, getGalleryShareLink);
app.get('/groups/:groupId/share-link', isAuthenticated, getGroupShareLink);

const post = (path: string, body: object, user = 'joiner') => request(server).post(path).set('x-user', user).send(body);

const install = (model: any, row: () => Row) => {
  model.findUnique.mockImplementation(async ({ where, select }: any) => {
    const r = row();
    if (where.id !== r.id && (!where.joinCode || where.joinCode !== r.joinCode)) return null;
    const userId = select?.memberships?.where.userId;
    return { ...r, memberships: r.members.filter(m => m === userId).map(id => ({ id })), _count: { memberships: r.members.length } };
  });
  model.updateMany.mockImplementation(async ({ where, data }: any) => {
    const r = row();
    if (where.id !== r.id || r.joinCode !== where.joinCode) return { count: 0 };
    r.joinCode = data.joinCode;
    return { count: 1 };
  });
};

beforeEach(async () => {
  vi.restoreAllMocks();
  await (redis as any).flushall();
  gallery = { id: GALLERY, joinCode: 'ABCDEFGH', name: 'Beach Trip', iconUrl: null, ownerId: 'owner', members: ['owner', 'member'] };
  group = { id: GROUP, joinCode: 'JKMNPQRS', name: 'Family', iconUrl: null, ownerId: 'owner', members: ['owner'] };
  install(db.gallery, () => gallery);
  install(db.community, () => group);
  db.gallery.findFirst.mockImplementation(async ({ where }: any) =>
    gallery.members.includes(where.OR[0].ownerId) ? { id: GALLERY, name: gallery.name } : null);
  db.$transaction.mockImplementation((fn: any) => fn(db));
  db.membership.findUnique.mockResolvedValue(null);
  db.membership.upsert.mockReset().mockResolvedValue({ id: 'new' });
  db.communityMembership.upsert.mockReset().mockResolvedValue({ id: 'new' });
  db.communityMembership.findUnique.mockImplementation(async ({ where }: any) =>
    group.members.includes(where.userId_communityId.userId) ? { id: 'm' } : null);
});

describe('join code format', () => {
  it('is long enough and drawn from the whole unambiguous alphabet', () => {
    const codes = Array.from({ length: 2000 }, generateJoinCode);
    expect(codes.every(isJoinCode)).toBe(true);
    expect(new Set(codes).size).toBe(2000);
    const alphabet = new Set(codes.join(''));
    expect(alphabet.size).toBe(31);
    // Bits of entropy per code
    expect(8 * Math.log2(alphabet.size)).toBeGreaterThan(39);
  });

  it('does not use Math.random', () => {
    const random = vi.spyOn(Math, 'random');
    generateJoinCode();
    expect(random).not.toHaveBeenCalled();
  });

  it('ignores case, spaces and dashes', () => {
    expect(normalizeJoinCode(' abcd - efgh\n')).toBe('ABCDEFGH');
    expect(isJoinCode('ABCDEFG')).toBe(false);
    expect(isJoinCode('ABCDEFG0')).toBe(false);
  });
});

describe('share link', () => {
  it('returns the link with a code that is created once and then kept', async () => {
    gallery.joinCode = null;
    const get = () => request(server).get(`/galleries/${GALLERY}/share-link`).set('x-user', 'member');
    const first = await get();
    const second = await get();
    expect(first.body).toEqual({ shareLink: `https://focal.app/gallery/join/${GALLERY}`, joinCode: gallery.joinCode });
    expect(isJoinCode(first.body.joinCode)).toBe(true);
    expect(second.body).toEqual(first.body);
  });

  it('creates codes for groups too', async () => {
    group.joinCode = null;
    const res = await request(server).get(`/groups/${GROUP}/share-link`).set('x-user', 'owner');
    expect(res.body).toEqual({ shareLink: `https://focal.app/group/join/${GROUP}`, joinCode: group.joinCode });
    expect(isJoinCode(res.body.joinCode)).toBe(true);
  });

  it('gives a stranger nothing and creates no code', async () => {
    gallery.joinCode = null;
    const res = await request(server).get(`/galleries/${GALLERY}/share-link`).set('x-user', 'joiner');
    expect(res.status).toBe(404);
    expect(gallery.joinCode).toBeNull();
  });
});

describe('ensureJoinCode collisions', () => {
  it('tries another code when a code is taken', async () => {
    gallery.joinCode = null;
    db.gallery.updateMany.mockImplementationOnce(async () => {
      throw new Prisma.PrismaClientKnownRequestError('taken', { code: 'P2002', clientVersion: 'x' });
    });
    const code = await ensureJoinCode('gallery', GALLERY);
    expect(gallery.joinCode).toBe(code);
    expect(db.gallery.updateMany.mock.calls.at(-1)[0].where).toEqual({ id: GALLERY, joinCode: null });
  });

  it('returns the code another request saved first', async () => {
    gallery.joinCode = null;
    db.gallery.updateMany.mockImplementationOnce(async () => { gallery.joinCode = 'WWWWWWWW'; return { count: 0 }; });
    expect(await ensureJoinCode('gallery', GALLERY)).toBe('WWWWWWWW');
  });

  it('gives up after a few collisions and passes other errors on', async () => {
    gallery.joinCode = null;
    db.gallery.updateMany.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('taken', { code: 'P2002', clientVersion: 'x' }));
    await expect(ensureJoinCode('gallery', GALLERY)).rejects.toThrow('unique join code');
    db.gallery.updateMany.mockRejectedValue(new Error('db down'));
    await expect(ensureJoinCode('gallery', GALLERY)).rejects.toThrow('db down');
  });
});

describe('POST /join/preview', () => {
  const preview = { type: 'gallery', id: GALLERY, name: 'Beach Trip', iconUrl: null, memberCount: 2, isMember: false };

  it('finds a gallery by a loosely typed code and returns only the preview fields', async () => {
    const res = await post('/join/preview', { code: ' abcd-efgh ' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual(preview);
  });

  it('finds galleries and groups by id, and groups by code', async () => {
    expect((await post('/join/preview', { type: 'gallery', id: GALLERY })).body).toEqual(preview);
    const expected = { type: 'group', id: GROUP, name: 'Family', iconUrl: null, memberCount: 1, isMember: false };
    expect((await post('/join/preview', { type: 'group', id: GROUP })).body).toEqual(expected);
    expect((await post('/join/preview', { code: group.joinCode! })).body).toEqual(expected);
  });

  it('tells members they already belong', async () => {
    expect((await post('/join/preview', { type: 'gallery', id: GALLERY }, 'member')).body.isMember).toBe(true);
  });

  it('answers 404 for unknown invites, 400 for malformed ones and 401 when signed out', async () => {
    expect((await post('/join/preview', { code: 'ZZZZZZZZ' })).status).toBe(404);
    expect((await post('/join/preview', { type: 'gallery', id: GROUP })).status).toBe(404);
    for (const body of [{}, { code: 'ABC' }, { code: ['ABCDEFGH'] }, { type: 'user', id: GALLERY }, { type: 'gallery', id: 'x' }]) {
      expect((await post('/join/preview', body)).status).toBe(400);
    }
    expect((await request(server).post('/join/preview').send({ code: 'ABCDEFGH' })).status).toBe(401);
  });
});

describe('POST /join', () => {
  it('joins the gallery or group a code belongs to as a plain member', async () => {
    const res = await post('/join', { code: 'abcd efgh' });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ type: 'gallery', id: GALLERY });
    expect(db.membership.upsert.mock.calls[0][0].create).toEqual({ userId: 'joiner', galleryId: GALLERY, role: 'MEMBER' });

    expect((await post('/join', { code: group.joinCode! })).body).toEqual({ type: 'group', id: GROUP });
    expect(db.communityMembership.upsert.mock.calls[0][0].create).toEqual({ userId: 'joiner', communityId: GROUP, role: 'MEMBER' });
  });

  it('joins nothing for an unknown code', async () => {
    expect((await post('/join', { code: 'ZZZZZZZZ' })).status).toBe(404);
    expect(db.membership.upsert).not.toHaveBeenCalled();
  });
});

describe('code lookup limit', () => {
  it('stops a user after 10 lookups across both endpoints, but not other users or links', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      statuses.push((await post(i % 2 ? '/join' : '/join/preview', { code: 'ZZZZZZZZ' }, 'guesser')).status);
    }
    expect(statuses).toEqual([...Array(10).fill(404), 429, 429]);

    const blocked = await post('/join/preview', { code: 'ABCDEFGH' }, 'guesser');
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect((await post('/join/preview', { type: 'gallery', id: GALLERY }, 'guesser')).status).toBe(200);
    expect((await post('/join/preview', { code: 'ABCDEFGH' }, 'someone-else')).status).toBe(200);
  });

  it('refuses code lookups when Redis is down, while links keep working', async () => {
    vi.spyOn(redis as any, 'eval').mockRejectedValue(new Error('ECONNREFUSED'));
    expect((await post('/join/preview', { code: 'ABCDEFGH' })).status).toBe(503);
    expect((await post('/join/preview', { type: 'gallery', id: GALLERY })).status).toBe(200);
  });
});

it('searches galleries without the `mode` option, which MySQL does not support', async () => {
  db.gallery.findMany.mockResolvedValue([]);
  db.gallery.count.mockResolvedValue(0);
  const res = await request(server).get('/galleries/search?search=beach&name=trip&location=lisbon').set('x-user', 'member');
  expect(res.status).toBe(200);
  const where = JSON.stringify(db.gallery.findMany.mock.calls[0][0].where);
  expect(where).toContain('"contains":"beach"');
  expect(where).not.toContain('mode');
});
