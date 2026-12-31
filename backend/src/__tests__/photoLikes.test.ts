import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  db: {
    membership: { findFirst: vi.fn() },
    photo: { findFirst: vi.fn() },
    photoLike: { createMany: vi.fn(), count: vi.fn() },
    user: { findUnique: vi.fn() },
    notification: { findFirst: vi.fn() },
    userBlock: { count: vi.fn(async () => 0) },
    device: { findMany: vi.fn(), deleteMany: vi.fn() },
  } as any,
  redisSet: vi.fn(),
  record: vi.fn(),
  push: vi.fn(),
}));

vi.mock('@prisma/client', () => ({ PrismaClient: vi.fn(() => h.db) }));
vi.mock('../../libs/redis.js', () => ({ redis: { set: h.redisSet } }));
vi.mock('../../libs/socket.manager.js', () => ({}));
vi.mock('../../libs/queue.js', () => ({ photoQueue: { add: vi.fn() } }));
vi.mock('../../libs/rateLimiter.js', () => ({ checkAndRecordUpload: vi.fn() }));
vi.mock('../../libs/s3.js', () => ({ s3Client: {} }));
vi.mock('../api/notifications/notifications.service.js', () => ({
  createNotificationRecord: h.record, sendPushNotifications: h.push,
}));

import { likePhoto } from '../api/galleries/photos/photos.service.js';

let photo: any;

beforeEach(() => {
  vi.clearAllMocks();
  photo = { id: 'p', uploaderId: 'author', thumbnailUrl: 'thumb', deletedAt: null };
  h.db.membership.findFirst.mockResolvedValue({ id: 'm' });
  // Honours a deletedAt filter only if the query has one, like the database.
  h.db.photo.findFirst.mockImplementation(async ({ where }: any) =>
    'deletedAt' in where && photo.deletedAt !== where.deletedAt ? null : photo);
  h.db.photoLike.createMany.mockResolvedValue({ count: 1 });
  h.db.photoLike.count.mockResolvedValue(1);
  h.db.user.findUnique.mockResolvedValue({ name: 'Alice', handle: 'alice' });
  h.db.notification.findFirst.mockResolvedValue(null);
  h.db.device.findMany.mockResolvedValue([{ token: 't' }]);
  h.redisSet.mockResolvedValue('OK');
  h.push.mockResolvedValue([]);
});

describe('likePhoto', () => {
  it('notifies the uploader of a first like, with the gallery to open', async () => {
    expect(await likePhoto('alice', 'g', 'p')).toEqual({ liked: true, likeCount: 1 });
    expect(h.record).toHaveBeenCalledWith(
      'author', 'alice', 'LIKE', expect.objectContaining({ galleryId: 'g' }), 'p', 'photo');
    expect(h.push).toHaveBeenCalledTimes(1);
  });

  it('does not add a second notification when a photo is unliked and liked again', async () => {
    h.db.notification.findFirst.mockResolvedValue({ id: 'n' });
    await likePhoto('alice', 'g', 'p');
    expect(h.db.notification.findFirst.mock.calls[0]![0].where)
      .toEqual({ recipientId: 'author', actorId: 'alice', type: 'LIKE', referenceId: 'p' });
    expect(h.record).not.toHaveBeenCalled();
  });

  it('does not notify when the photo was already liked', async () => {
    h.db.photoLike.createMany.mockResolvedValue({ count: 0 });
    expect(await likePhoto('alice', 'g', 'p')).toEqual({ liked: true, likeCount: 1 });
    expect(h.record).not.toHaveBeenCalled();
    expect(h.push).not.toHaveBeenCalled();
  });

  it('refuses a deleted photo', async () => {
    photo.deletedAt = new Date();
    await expect(likePhoto('alice', 'g', 'p')).rejects.toThrow('Not found');
    expect(h.db.photoLike.createMany).not.toHaveBeenCalled();
  });
});
