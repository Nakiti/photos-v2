import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@prisma/client', () => {
  const fn = vi.fn;
  const instance = {
    photo: { findMany: fn(), findFirst: fn(), update: fn((a: any) => ({ op: 'photo.update', ...a })), updateMany: fn((a: any) => ({ op: 'photo.updateMany', ...a })) },
    gallery: { findUnique: fn() },
    membership: { findFirst: fn() },
    tag: { findFirst: fn(), delete: fn((a: any) => ({ op: 'tag.delete', ...a })) },
    photoTag: { create: fn((a: any) => ({ op: 'photoTag.create', ...a })), delete: fn((a: any) => ({ op: 'photoTag.delete', ...a })) },
    $transaction: fn().mockResolvedValue([]),
  };
  class PrismaClientKnownRequestError extends Error { code = ''; }
  return { PrismaClient: fn(() => instance), Prisma: { PrismaClientKnownRequestError } };
});
vi.mock('../../libs/redis.js', () => ({ redis: {} }));
vi.mock('../../libs/socket.manager.js', () => ({ broadcastPhotoTagged: vi.fn(), broadcastNewPhoto: vi.fn(), broadcastPhotoDeleted: vi.fn(), broadcastPhotoUpdated: vi.fn() }));
vi.mock('../../libs/queue.js', () => ({ photoQueue: { add: vi.fn() } }));
vi.mock('../../libs/rateLimiter.js', () => ({ checkAndRecordUpload: vi.fn() }));
vi.mock('../../libs/s3.js', () => ({ s3Client: { send: vi.fn() } }));
vi.mock('../api/notifications/notifications.service.js', () => ({}));
vi.mock('../api/galleries/galleries.service.js', () => ({ getGalleryDetails: vi.fn() }));
vi.mock('../api/galleries/members/members.service.js', () => ({}));

import { PrismaClient } from '@prisma/client';
import { listPhotoChanges, InvalidCursorError } from '../api/galleries/photos/photos.service.js';
import { getPhotoChanges } from '../api/galleries/photos/photos.controller.js';
import { getGalleryDetails } from '../api/galleries/galleries.service.js';
import { applyTagToPhoto, removeTagFromPhoto } from '../api/galleries/photos/photoTags/photoTags.service.js';
import { deleteTag } from '../api/galleries/tags/tags.service.js';

const db = new PrismaClient() as any;
type Row = { id: string; updatedAt: Date; deletedAt: Date | null; visible: string; s3Key: string; thumbnailKey: null };
let rows: Row[];
const row = (id: string, ms: number, extra: Partial<Row> = {}): Row =>
  ({ id, updatedAt: new Date(ms), deletedAt: null, visible: 'VISIBLE', s3Key: id, thumbnailKey: null, ...extra });

const NOW = Date.UTC(2026, 0, 1);
afterEach(() => { vi.useRealTimers(); });
beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  db.$transaction.mockResolvedValue([]);
  db.gallery.findUnique.mockResolvedValue({ ownerId: 'owner' });
  db.membership.findFirst.mockResolvedValue({ role: 'MEMBER' });
  // Evaluates the real where/orderBy the service builds.
  db.photo.findMany.mockImplementation(async ({ where, take }: any) =>
    rows
      .filter(r => !where.visible || r.visible === where.visible)
      .filter(r => !where.OR
        || r.updatedAt > where.OR[0].updatedAt.gt
        || (+r.updatedAt === +where.OR[1].updatedAt && r.id > where.OR[1].id.gt))
      .sort((a, b) => +a.updatedAt - +b.updatedAt || (a.id < b.id ? -1 : 1))
      .slice(0, take));
});

async function drain(cursor?: string, limit = 2) {
  const ids: string[] = []; const deleted: string[] = []; let pages = 0; let page;
  do {
    page = await listPhotoChanges('g', 'u', cursor, limit);
    ids.push(...page.photos.map((p: any) => p.id)); deleted.push(...page.deletedIds);
    cursor = page.nextCursor;
    if (++pages > 50) throw new Error('never terminates');
  } while (page.hasMore);
  return { ids, deleted, cursor: cursor!, pages };
}

describe('listPhotoChanges', () => {
  it('pages through equal timestamps without skipping or repeating', async () => {
    rows = ['a', 'b', 'c', 'd', 'e'].map(id => row(id, 1000));
    const r = await drain();
    expect(r.ids).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(r.pages).toBe(3);
    expect((await drain(r.cursor)).ids).toEqual([]);
  });

  it('returns old photos again when they are re-tagged, and deleted ones as ids', async () => {
    rows = [row('a', 1000), row('b', 2000), row('c', 3000)];
    const { cursor } = await drain();
    rows[0]!.updatedAt = new Date(4000);
    rows[1] = row('b', 5000, { deletedAt: new Date(5000) });
    expect(await drain(cursor)).toMatchObject({ ids: ['a'], deleted: ['b'] });
  });

  it('re-reads rows that commit late with an earlier updatedAt', async () => {
    rows = [row('a', NOW - 1000)];
    const { cursor } = await drain();
    rows.push(row('late', NOW - 3000));
    expect((await drain(cursor)).ids).toContain('late');
  });

  it('measures the overlap from the first page of a slow multi-page sync', async () => {
    rows = [row('a', NOW - 3000), row('b', NOW - 2000), row('c', NOW - 1000)];
    const first = await listPhotoChanges('g', 'u', undefined, 2);
    expect(first.hasMore).toBe(true);
    vi.setSystemTime(NOW + 60_000);
    rows.push(row('late', NOW - 2500)); // behind page 1
    const { cursor } = await drain(first.nextCursor);
    expect((await drain(cursor)).ids).toContain('late');
  });

  it('terminates when more than one page changed inside the overlap window', async () => {
    rows = Array.from({ length: 9 }, (_, i) => row(`p${i}`, NOW - 10));
    const { cursor } = await drain();
    expect((await drain(cursor)).ids).toHaveLength(9);
  });

  it('gives an empty gallery a usable cursor', async () => {
    rows = [];
    const { cursor } = await drain();
    rows = [row('a', 1000)];
    expect((await drain(cursor)).ids).toEqual(['a']);
  });

  it('hides photos in review from members but not from admins or the owner', async () => {
    rows = [row('a', 1000), row('hidden', 2000, { visible: 'IN_REVIEW' })];
    expect((await drain()).ids).toEqual(['a']);
    db.membership.findFirst.mockResolvedValue({ role: 'ADMIN' });
    expect((await drain()).ids).toEqual(['a', 'hidden']);
    expect((await listPhotoChanges('g', 'owner', undefined, 10)).photos).toHaveLength(2);
  });

  it.each(['garbage', Buffer.from('{}').toString('base64url'), Buffer.from('["x","y",null]').toString('base64url'), Buffer.from('[1e99,"y",null]').toString('base64url')])(
    'rejects malformed cursor %s', async (c) => {
      await expect(listPhotoChanges('g', 'u', c, 10)).rejects.toThrow(InvalidCursorError);
    });
});

describe('GET /photos/changes controller', () => {
  const call = async (query: any) => {
    const res: any = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() };
    await getPhotoChanges({ user: { id: 'u' }, params: { galleryId: 'g' }, query } as any, res);
    return res.status.mock.calls[0][0];
  };
  it('checks access and maps bad input to 400', async () => {
    rows = [];
    vi.mocked(getGalleryDetails).mockResolvedValueOnce(null);
    expect(await call({})).toBe(403);
    expect(db.photo.findMany).not.toHaveBeenCalled();
    vi.mocked(getGalleryDetails).mockResolvedValue({} as any);
    expect(await call({ cursor: 'garbage' })).toBe(400);
    expect(await call({ limit: '0' })).toBe(400);
    expect(await call({})).toBe(200);
  });
});

describe('tag changes bump Photo.updatedAt', () => {
  const ops = () => db.$transaction.mock.calls[0][0].map((o: any) => o.op);
  beforeEach(() => {
    db.photo.findFirst.mockResolvedValue({ id: 'p' });
    db.tag.findFirst.mockResolvedValue({ id: 't' });
  });
  it('on apply', async () => {
    await applyTagToPhoto('g', 'p', 't');
    expect(ops()).toEqual(['photoTag.create', 'photo.update']);
    expect(db.photo.update.mock.calls[0][0]).toEqual({ where: { id: 'p' }, data: { updatedAt: new Date(NOW) } });
  });
  it('on remove', async () => {
    expect(await removeTagFromPhoto('g', 'p', 't')).toBe(true);
    expect(ops()).toEqual(['photoTag.delete', 'photo.update']);
  });
  it('on tag deletion, before the cascade removes the links', async () => {
    expect(await deleteTag('g', 't')).toBe(true);
    expect(ops()).toEqual(['photo.updateMany', 'tag.delete']);
    expect(db.photo.updateMany.mock.calls[0][0].where).toEqual({ galleryId: 'g', photoTags: { some: { tagId: 't' } } });
  });
});
