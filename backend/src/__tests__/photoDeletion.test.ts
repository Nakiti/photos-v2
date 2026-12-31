import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  db: {
    photo: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
    photoLike: { deleteMany: vi.fn() },
    photoTag: { deleteMany: vi.fn() },
    gallery: { update: vi.fn() },
    membership: { findUnique: vi.fn() },
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
  } as any,
  add: vi.fn(),
  send: vi.fn(),
}));

vi.mock('@prisma/client', () => ({ PrismaClient: vi.fn(() => h.db) }));
vi.mock('../../libs/redis.js', () => ({ redis: {} }));
vi.mock('../../libs/socket.manager.js', () => ({ broadcastNewPhoto: vi.fn(), broadcastPhotoDeleted: vi.fn() }));
vi.mock('../../libs/queue.js', () => ({ photoQueue: { add: h.add } }));
vi.mock('../../libs/rateLimiter.js', () => ({ checkAndRecordUpload: vi.fn() }));
vi.mock('../../libs/s3.js', () => ({ s3Client: { send: h.send } }));
vi.mock('../api/notifications/notifications.service.js', () => ({}));

import { deletePhoto } from '../api/galleries/photos/photos.service.js';
import { deletePhotoFiles } from '../api/galleries/photos/photoFiles.service.js';

const photo = (deletePermission: string) => ({
  id: 'p1', galleryId: 'g1', uploaderId: 'author', s3Key: 'photos/g1/a.jpg', thumbnailKey: 'thumbnails/g1/a.jpg',
  deletedAt: null, gallery: { ownerId: 'owner', deletePermission },
});

beforeEach(() => {
  vi.clearAllMocks();
  h.db.$transaction.mockImplementation((fn: any) => fn(h.db));
  h.db.photo.updateMany.mockResolvedValue({ count: 1 });
  h.db.photo.findMany.mockResolvedValue([]);
  h.db.membership.findUnique.mockResolvedValue({ role: 'MEMBER' });
  h.add.mockResolvedValue({});
  h.send.mockResolvedValue({});
});

describe('deletePhoto permissions', () => {
  it.each([
    ['ADMINS_AUTHORS', 'author', 'MEMBER', true],
    ['ADMIN', 'author', 'MEMBER', false],
    ['ADMIN', 'author', 'ADMIN', true],
    ['ADMIN', 'owner', 'MEMBER', true],
    ['ADMINS_AUTHORS', 'someone', 'MEMBER', false],
    ['ADMINS_AUTHORS', 'someone', 'ADMIN', true],
  ])('%s: %s with role %s -> %s', async (setting, user, role, allowed) => {
    h.db.photo.findUnique.mockResolvedValue(photo(setting));
    h.db.membership.findUnique.mockResolvedValue({ role });
    expect(await deletePhoto(user, 'g1', 'p1')).toBe(allowed);
    expect(h.add).toHaveBeenCalledTimes(allowed ? 1 : 0);
  });
});

describe('gallery totals', () => {
  it.each([
    ['the newest remaining photo', { createdAt: new Date(5000) }, new Date(5000)],
    ['null when no photos remain', null, null],
  ])('sets lastPhotoAt to %s', async (_name, newest, lastPhotoAt) => {
    h.db.photo.findUnique.mockResolvedValue(photo('ADMINS_AUTHORS'));
    h.db.photo.findFirst.mockResolvedValue(newest);
    await deletePhoto('author', 'g1', 'p1');
    expect(h.db.photo.findFirst.mock.calls[0]![0]).toMatchObject({
      where: { galleryId: 'g1', deletedAt: null }, orderBy: { createdAt: 'desc' },
    });
    expect(h.db.gallery.update).toHaveBeenCalledWith({
      where: { id: 'g1' }, data: { photoCount: { decrement: 1 }, lastPhotoAt },
    });
    const at = (fn: any) => fn.mock.invocationCallOrder[0];
    expect(at(h.db.$queryRaw)).toBeLessThan(at(h.db.photo.updateMany));
    expect(at(h.db.photo.updateMany)).toBeLessThan(at(h.db.photo.findFirst));
  });
});

describe('photo file cleanup', () => {
  it('queues both files with retries', async () => {
    h.db.photo.findUnique.mockResolvedValue(photo('ADMINS_AUTHORS'));
    await deletePhoto('author', 'g1', 'p1');
    expect(h.add).toHaveBeenCalledWith(
      'delete-photo-files',
      { photoId: 'p1', galleryId: 'g1', keys: ['photos/g1/a.jpg', 'thumbnails/g1/a.jpg'] },
      expect.objectContaining({ attempts: 8 }),
    );
  });

  it('still succeeds when the queue is unavailable', async () => {
    h.db.photo.findUnique.mockResolvedValue(photo('ADMINS_AUTHORS'));
    h.add.mockRejectedValue(new Error('redis down'));
    expect(await deletePhoto('author', 'g1', 'p1')).toBe(true);
  });

  it('skips keys from other galleries and keys a live photo uses', async () => {
    h.db.photo.findMany.mockResolvedValue([{ s3Key: 'photos/g1/other.jpg', thumbnailKey: 'thumbnails/g1/a.jpg' }]);
    const deleted = await deletePhotoFiles('g1', ['photos/g1/a.jpg', 'thumbnails/g1/a.jpg', 'photos/g2/x.jpg']);
    expect(deleted).toEqual(['photos/g1/a.jpg']);
    expect(h.send.mock.calls[0]![0].input.Delete.Objects).toEqual([{ Key: 'photos/g1/a.jpg' }]);
  });

  it('throws on per-key S3 errors so the job retries', async () => {
    h.send.mockResolvedValue({ Errors: [{ Key: 'photos/g1/a.jpg', Code: 'InternalError' }] });
    await expect(deletePhotoFiles('g1', ['photos/g1/a.jpg'])).rejects.toThrow('InternalError');
  });
});
