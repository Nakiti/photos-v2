import { describe, it, expect, vi, beforeEach } from 'vitest';
import bcrypt from 'bcryptjs';

const h = vi.hoisted(() => {
  const model = () => ({
    findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(),
    update: vi.fn(), updateMany: vi.fn(), delete: vi.fn(), deleteMany: vi.fn(), aggregate: vi.fn(),
  });
  class PrismaClientKnownRequestError extends Error {
    constructor(public code: string, public meta?: any) { super(code); }
  }
  return {
    db: {
      user: model(), gallery: model(), community: model(), membership: model(), communityMembership: model(),
      photo: model(), photoLike: model(), photoTag: model(),
      $queryRaw: vi.fn(), $transaction: vi.fn(),
    } as any,
    PrismaClientKnownRequestError,
    addBulk: vi.fn(), send: vi.fn(),
    broadcastPhotoDeleted: vi.fn(), disconnectUser: vi.fn(), invalidateUserCache: vi.fn(),
    revokeAllUserTokens: vi.fn(), clearPasswordReset: vi.fn(),
  };
});

vi.mock('@prisma/client', () => ({
  PrismaClient: vi.fn(() => h.db),
  Prisma: {
    join: (v: unknown) => v,
    TransactionIsolationLevel: { ReadCommitted: 'ReadCommitted' },
    PrismaClientKnownRequestError: h.PrismaClientKnownRequestError,
  },
}));
vi.mock('../../libs/queue.js', () => ({ photoQueue: { addBulk: h.addBulk } }));
vi.mock('../../libs/s3.js', () => ({ s3Client: { send: h.send } }));
vi.mock('../../libs/socket.manager.js', () => ({
  broadcastPhotoDeleted: h.broadcastPhotoDeleted, disconnectUser: h.disconnectUser, broadcastGalleryUpdated: vi.fn(),
}));
vi.mock('../middleware/auth.middleware.js', () => ({ invalidateUserCache: h.invalidateUserCache }));
vi.mock('../api/auth/auth.service.js', () => ({
  revokeAllUserTokens: h.revokeAllUserTokens, clearPasswordReset: h.clearPasswordReset,
}));

import { deleteAccount } from '../api/users/account.service.js';
import { deleteMyAccount } from '../api/users/users.controller.js';
import { deleteGallery } from '../api/galleries/galleries.service.js';
import { deleteGroup } from '../api/groups/groups.service.js';
import { deleteStoredFiles } from '../api/galleries/photos/photoFiles.service.js';
import { ownedImageKey, photoFileKeys, queueStoredFileDeletion } from '../../libs/storedFiles.js';

const db = h.db;
const hash = bcrypt.hashSync('right', 4);
const queuedKeys = () => h.addBulk.mock.calls.flatMap(([jobs]) => jobs.flatMap((j: any) => j.data.keys));

beforeEach(() => {
  vi.resetAllMocks();
  db.$transaction.mockImplementation((fn: any) => fn(db));
  db.$queryRaw.mockResolvedValue([{ id: 'locked' }]);
  db.user.findUnique.mockResolvedValue({ password: hash, email: 'u@x.test' });
  db.user.findUniqueOrThrow.mockResolvedValue({ avatarUrl: null });
  for (const m of ['gallery', 'community', 'photo']) db[m].findMany.mockResolvedValue([]);
  db.photo.aggregate.mockResolvedValue({ _count: { _all: 0 }, _max: { createdAt: null } });
  h.addBulk.mockResolvedValue([]);
  h.send.mockResolvedValue({});
  h.revokeAllUserTokens.mockResolvedValue(undefined);
  h.clearPasswordReset.mockResolvedValue(undefined);
});

describe('deleteAccount', () => {
  it('changes nothing when the password is wrong', async () => {
    expect(await deleteAccount('u', 'wrong')).toBe(false);
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(h.disconnectUser).not.toHaveBeenCalled();
  });

  it('hands an owned gallery to its successor instead of deleting it', async () => {
    db.gallery.findMany.mockResolvedValue([{ id: 'g', communityId: null, iconUrl: null }]);
    db.membership.findFirst.mockResolvedValue({ id: 'm', userId: 'next' });
    await deleteAccount('u', 'right');

    expect(db.membership.findFirst.mock.calls[0][0]).toMatchObject({
      where: { galleryId: 'g', userId: { not: 'u' } },
      orderBy: [{ role: 'asc' }, { joinedAt: 'asc' }, { id: 'asc' }],
    });
    expect(db.gallery.update).toHaveBeenCalledWith({ where: { id: 'g' }, data: { ownerId: 'next' } });
    expect(db.membership.update).toHaveBeenCalledWith({ where: { id: 'm' }, data: { role: 'ADMIN' } });
    expect(db.gallery.delete).not.toHaveBeenCalled();
  });

  it('deletes a gallery and group nobody else is in, with their files', async () => {
    db.gallery.findMany.mockResolvedValue([{ id: 'g', communityId: 'c9', iconUrl: 'https://cdn/icons/g-1.jpg' }]);
    db.community.findMany.mockResolvedValue([{ id: 'c', iconUrl: 'https://cdn/community-icons/c/1.png' }]);
    db.membership.findFirst.mockResolvedValue(null);
    db.communityMembership.findFirst.mockResolvedValue(null);
    db.photo.findMany.mockResolvedValueOnce([
      { galleryId: 'g', s3Key: 'photos/g/x/1.jpg', thumbnailKey: 'thumbnails/g/x/1.jpg' },
    ]);
    db.user.findUniqueOrThrow.mockResolvedValue({ avatarUrl: 'https://cdn/avatars/u-1.jpg' });
    await deleteAccount('u', 'right');

    expect(db.gallery.delete).toHaveBeenCalledWith({ where: { id: 'g' } });
    expect(db.community.delete).toHaveBeenCalledWith({ where: { id: 'c' } });
    expect(db.community.update).toHaveBeenCalledWith({
      where: { id: 'c9' }, data: { galleryCount: { decrement: 1 } },
    });
    expect(queuedKeys().sort()).toEqual([
      'avatars/u-1.jpg', 'community-icons/c/1.png', 'icons/g-1.jpg', 'photos/g/x/1.jpg', 'thumbnails/g/x/1.jpg',
    ]);
  });

  it("soft-deletes photos in other people's galleries before the user row goes", async () => {
    const remainingAt = new Date('2026-01-01');
    db.photo.findMany.mockResolvedValue([1, 2].map(n => (
      { id: `p${n}`, galleryId: 'g', s3Key: `photos/g/u/${n}.jpg`, thumbnailKey: null, deletedAt: null }
    )));
    db.photo.aggregate.mockResolvedValue({ _count: { _all: 4 }, _max: { createdAt: remainingAt } });
    const order: string[] = [];
    db.photo.updateMany.mockImplementation(async () => { order.push('tombstone'); });
    db.user.delete.mockImplementation(async () => { order.push('user'); });
    await deleteAccount('u', 'right');

    expect(order).toEqual(['tombstone', 'user']);
    expect(db.photo.updateMany).toHaveBeenCalledWith({
      where: { uploaderId: 'u', deletedAt: null }, data: { deletedAt: expect.any(Date) },
    });
    expect(db.gallery.update).toHaveBeenCalledWith({
      where: { id: 'g' }, data: { photoCount: 4, lastPhotoAt: remainingAt },
    });
    expect(h.broadcastPhotoDeleted).toHaveBeenCalledTimes(1);
  });

  it('ends every session and still succeeds when Redis is down', async () => {
    h.revokeAllUserTokens.mockRejectedValue(new Error('redis down'));
    h.addBulk.mockRejectedValue(new Error('redis down'));
    db.user.findUniqueOrThrow.mockResolvedValue({ avatarUrl: 'https://cdn/avatars/u-1.jpg' });
    expect(await deleteAccount('u', 'right')).toBe(true);
    expect(h.invalidateUserCache).toHaveBeenCalledWith('u');
    expect(h.disconnectUser).toHaveBeenCalledWith('u');
    expect(h.clearPasswordReset).toHaveBeenCalledWith('u@x.test');
  });

  it('retries a deadlock but not other errors', async () => {
    db.$transaction.mockRejectedValueOnce(new h.PrismaClientKnownRequestError('P2034'));
    expect(await deleteAccount('u', 'right')).toBe(true);
    expect(db.$transaction).toHaveBeenCalledTimes(2);

    db.$transaction.mockRejectedValueOnce(new Error('boom'));
    await expect(deleteAccount('u', 'right')).rejects.toThrow('boom');
    expect(db.$transaction).toHaveBeenCalledTimes(3);
    expect(h.disconnectUser).toHaveBeenCalledTimes(1);
  });
});

describe('DELETE /users/me', () => {
  const call = async (body: unknown) => {
    const res: any = { status: vi.fn(() => res), json: vi.fn(() => res), send: vi.fn(() => res) };
    await deleteMyAccount({ user: { id: 'u' }, body } as any, res, vi.fn());
    return res.status.mock.calls[0][0];
  };

  it('answers 403 (never 401) for a wrong password, 400 for none, 204 when done', async () => {
    expect(await call({ password: 'wrong' })).toBe(403);
    expect(await call(undefined)).toBe(400);
    expect(await call({ password: 'right' })).toBe(204);
  });
});

describe('stored file cleanup', () => {
  it('deleting a gallery queues its photos and icon', async () => {
    db.gallery.findUnique.mockResolvedValue({
      id: 'g', ownerId: 'u', communityId: null, iconUrl: 'https://cdn/icons/g-1.jpg',
    });
    db.photo.findMany.mockResolvedValue([{ galleryId: 'g', s3Key: 'photos/g/a.jpg', thumbnailKey: 'thumbnails/g/a.jpg' }]);
    await deleteGallery('u', 'g');
    expect(queuedKeys()).toEqual(['photos/g/a.jpg', 'thumbnails/g/a.jpg', 'icons/g-1.jpg']);
  });

  it('queues nothing when the gallery could not be deleted', async () => {
    db.gallery.findUnique.mockResolvedValue({ id: 'g', ownerId: 'u', communityId: null, iconUrl: 'https://cdn/icons/g-1.jpg' });
    db.gallery.delete.mockRejectedValue(new Error('db down'));
    await expect(deleteGallery('u', 'g')).rejects.toThrow('db down');
    expect(h.addBulk).not.toHaveBeenCalled();
  });

  it('deleting a group queues its icon', async () => {
    db.community.findUnique.mockResolvedValue({ ownerId: 'u', iconUrl: 'https://cdn/community-icons/c/1.png' });
    await deleteGroup('u', 'c');
    expect(queuedKeys()).toEqual(['community-icons/c/1.png']);
  });

  it("ignores URLs and keys that point at someone else's files", () => {
    expect(ownedImageKey('https://cdn/avatars/victim-1.jpg', 'avatars/u-')).toEqual([]);
    expect(ownedImageKey('not a url', 'avatars/u-')).toEqual([]);
    expect(photoFileKeys([{ galleryId: 'g', s3Key: 'photos/other/a.jpg', thumbnailKey: 'thumbnails/g/a.jpg' }]))
      .toEqual(['thumbnails/g/a.jpg']);
  });

  it('splits large deletions into retried jobs of at most 500 keys', () => {
    queueStoredFileDeletion(Array.from({ length: 1201 }, (_, i) => `k${i}`));
    const [jobs] = h.addBulk.mock.calls[0]!;
    expect(jobs.map((j: any) => j.data.keys.length)).toEqual([500, 500, 201]);
    expect(jobs[0]).toMatchObject({ name: 'delete-stored-files', opts: { attempts: 8 } });
  });

  it('keeps files a live photo uses, and throws on S3 errors so the job retries', async () => {
    db.photo.findMany.mockResolvedValue([{ s3Key: 'a', thumbnailKey: null }]);
    expect(await deleteStoredFiles(['a', 'b'])).toEqual(['b']);
    h.send.mockResolvedValue({ Errors: [{ Code: 'InternalError' }] });
    await expect(deleteStoredFiles(['b'])).rejects.toThrow('InternalError');
  });
});
