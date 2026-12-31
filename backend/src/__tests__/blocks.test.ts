import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => {
  const db: any = {
    user: { findUnique: vi.fn(), findMany: vi.fn(), count: vi.fn() },
    userBlock: { findMany: vi.fn(), createMany: vi.fn(), deleteMany: vi.fn(), count: vi.fn() },
    gallery: { findUnique: vi.fn(), update: vi.fn() },
    membership: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), upsert: vi.fn(), createMany: vi.fn() },
    community: { findUnique: vi.fn(), update: vi.fn() },
    communityMembership: { findUnique: vi.fn(), findMany: vi.fn(), upsert: vi.fn() },
    photo: { findFirst: vi.fn() },
    photoLike: { createMany: vi.fn(), count: vi.fn() },
    notification: { findFirst: vi.fn() },
    device: { findMany: vi.fn() },
  };
  db.$transaction = vi.fn((fn: any) => fn(db));
  db.$queryRaw = vi.fn();
  return { db, record: vi.fn(), push: vi.fn(), getGalleryDetails: vi.fn() };
});

vi.mock('@prisma/client', () => ({ PrismaClient: vi.fn(() => h.db) }));
vi.mock('../../libs/redis.js', () => ({ redis: { set: vi.fn().mockResolvedValue('OK') } }));
vi.mock('../../libs/queue.js', () => ({ photoQueue: { add: vi.fn() } }));
vi.mock('../../libs/s3.js', () => ({ s3Client: {} }));
vi.mock('../../libs/rateLimiter.js', () => ({ checkAndRecordUpload: vi.fn() }));
vi.mock('../../libs/socket.manager.js', () => ({ broadcastNewPhoto: vi.fn(), broadcastPhotoDeleted: vi.fn(), removeUserFromGalleryRoom: vi.fn() }));
vi.mock('../api/galleries/galleries.service.js', () => ({ getGalleryDetails: h.getGalleryDetails }));
vi.mock('../api/groups/groups.service.js', () => ({ getGroupDetails: async () => ({ id: 'c' }) }));
vi.mock('../api/notifications/notifications.service.js', () => ({
  createNotificationRecord: h.record,
  sendPushNotifications: h.push,
  smartThrottleNewPhoto: vi.fn(),
}));

import { blockUser, unblockUser } from '../api/users/blocks/blocks.controller.js';
import { getBlockedUserIdsFor } from '../api/users/blocks/blocks.service.js';
import { searchUsers } from '../api/users/user.service.js';
import { addMember, addCommunityMembersToGallery } from '../api/galleries/members/members.controller.js';
import { addMember as addGroupMember } from '../api/groups/members/members.controller.js';
import { likePhoto } from '../api/galleries/photos/photos.service.js';

const ME = '11111111-1111-4111-8111-111111111111';
const THEM = '22222222-2222-4222-8222-222222222222';
const COMMUNITY = '33333333-3333-4333-8333-333333333333';

const call = async (handler: any, { params = {}, body = {} }: any) => {
  const res: any = {
    status(code: number) { this.statusCode = code; return this; },
    json(data: any) { this.body = data; return this; },
    send() { return this; },
  };
  await handler({ user: { id: ME }, params, body }, res);
  return res;
};

beforeEach(() => {
  vi.clearAllMocks();
  h.db.userBlock.findMany.mockResolvedValue([]);
  h.db.userBlock.count.mockResolvedValue(0);
  h.getGalleryDetails.mockResolvedValue({ id: 'g' });
});

describe('block and unblock', () => {
  it('blocks an existing user, tolerating repeats', async () => {
    h.db.user.findUnique.mockResolvedValue({ id: THEM });
    expect((await call(blockUser, { params: { userId: THEM } })).statusCode).toBe(204);
    expect(h.db.userBlock.createMany).toHaveBeenCalledWith({
      data: [{ blockerId: ME, blockedId: THEM }],
      skipDuplicates: true,
    });
  });

  it.each([
    ['yourself', ME, 400],
    ['a malformed id', 'nope', 400],
    ['an unknown user', THEM, 404],
  ])('refuses to block %s', async (_name, userId, status) => {
    h.db.user.findUnique.mockResolvedValue(null);
    expect((await call(blockUser, { params: { userId } })).statusCode).toBe(status);
    expect(h.db.userBlock.createMany).not.toHaveBeenCalled();
  });

  it('only removes the caller\'s own block', async () => {
    expect((await call(unblockUser, { params: { userId: THEM } })).statusCode).toBe(204);
    expect(h.db.userBlock.deleteMany).toHaveBeenCalledWith({ where: { blockerId: ME, blockedId: THEM } });
  });

  it('collects blocks in both directions per user', async () => {
    h.db.userBlock.findMany.mockResolvedValue([
      { blockerId: 'a', blockedId: 'b' },
      { blockerId: 'c', blockedId: 'a' },
    ]);
    const result = await getBlockedUserIdsFor(['a', 'b']);
    expect(result.get('a')).toEqual(new Set(['b', 'c']));
    expect(result.get('b')).toEqual(new Set(['a']));
  });
});

describe('effects of a block', () => {
  it.each([
    ['the searcher blocked them', { blockerId: ME, blockedId: THEM }],
    ['they blocked the searcher', { blockerId: THEM, blockedId: ME }],
  ])('user search leaves them out when %s', async (_name, block) => {
    h.db.userBlock.findMany.mockResolvedValue([block]);
    h.db.user.findMany.mockResolvedValue([]);
    h.db.user.count.mockResolvedValue(0);
    await searchUsers(ME, { search: 'them' });
    for (const query of [h.db.user.findMany, h.db.user.count]) {
      expect(query.mock.calls[0][0].where.id).toEqual({ notIn: [THEM] });
    }
  });

  it('a blocked person cannot add the blocker to a gallery or group', async () => {
    h.db.community.findUnique.mockResolvedValue({ ownerId: ME });
    h.db.gallery.findUnique.mockResolvedValue({ ownerId: ME });
    h.db.userBlock.count.mockImplementation(async ({ where }: any) =>
      where.blockerId === THEM && where.blockedId === ME ? 1 : 0);

    const gallery = await call(addMember, { params: { galleryId: 'g' }, body: { userId: THEM } });
    const group = await call(addGroupMember, { params: { groupId: 'c' }, body: { userId: THEM } });
    expect([gallery.statusCode, group.statusCode]).toEqual([403, 403]);
    expect(h.db.membership.upsert).not.toHaveBeenCalled();
    expect(h.db.communityMembership.upsert).not.toHaveBeenCalled();
  });

  it('bulk-adding a group skips members who blocked the requester', async () => {
    h.db.gallery.findUnique.mockResolvedValue({ ownerId: ME });
    h.db.communityMembership.findMany.mockResolvedValue([{ userId: THEM }, { userId: 'other' }]);
    h.db.userBlock.findMany.mockResolvedValue([{ blockerId: THEM }]);
    h.db.membership.findMany.mockResolvedValue([]);
    const res = await call(addCommunityMembersToGallery, { params: { galleryId: 'g' }, body: { communityId: COMMUNITY } });
    expect(res.body.addedCount).toBe(1);
    expect(h.db.membership.createMany.mock.calls[0][0].data.map((m: any) => m.userId)).toEqual(['other']);
  });

  it.each([[1, 0], [0, 1]])('a like with %i block(s) between the two sends %i notification(s)', async (blocks, sent) => {
    h.db.membership.findFirst.mockResolvedValue({ id: 'm' });
    h.db.photo.findFirst.mockResolvedValue({ id: 'p', uploaderId: THEM, thumbnailUrl: null });
    h.db.photoLike.createMany.mockResolvedValue({ count: 1 });
    h.db.photoLike.count.mockResolvedValue(1);
    h.db.device.findMany.mockResolvedValue([{ token: 't' }]);
    h.push.mockResolvedValue([]);
    h.db.userBlock.count.mockResolvedValue(blocks);
    expect(await likePhoto(ME, 'g', 'p')).toEqual({ liked: true, likeCount: 1 });
    expect(h.record).toHaveBeenCalledTimes(sent);
    expect(h.push).toHaveBeenCalledTimes(sent);
  });
});
