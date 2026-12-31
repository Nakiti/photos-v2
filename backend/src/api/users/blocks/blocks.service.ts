import { PrismaClient } from '@prisma/client';
import { toMediaUrl } from '../../../../libs/media.js';

const prisma = new PrismaClient();

/** Users this person has blocked, most recent first. */
export async function listBlocks(blockerId: string) {
  const blocks = await prisma.userBlock.findMany({
    where: { blockerId },
    orderBy: { createdAt: 'desc' },
    select: {
      createdAt: true,
      blocked: { select: { id: true, name: true, handle: true, avatarUrl: true } },
    },
  });
  return blocks.map(({ createdAt, blocked }) => ({
    ...blocked,
    avatarUrl: toMediaUrl(blocked.avatarUrl),
    blockedAt: createdAt,
  }));
}

/** Blocks a user. Repeating it is harmless. Returns false if the user doesn't exist. */
export async function blockUser(blockerId: string, blockedId: string): Promise<boolean> {
  const user = await prisma.user.findUnique({ where: { id: blockedId }, select: { id: true } });
  if (!user) return false;
  await prisma.userBlock.createMany({ data: [{ blockerId, blockedId }], skipDuplicates: true });
  return true;
}

export async function unblockUser(blockerId: string, blockedId: string) {
  await prisma.userBlock.deleteMany({ where: { blockerId, blockedId } });
}

/** True if `blockerId` has blocked `blockedId`. */
export async function hasBlocked(blockerId: string, blockedId: string): Promise<boolean> {
  return (await prisma.userBlock.count({ where: { blockerId, blockedId } })) > 0;
}

/** True if either user has blocked the other. */
export async function isBlockedBetween(userA: string, userB: string): Promise<boolean> {
  const count = await prisma.userBlock.count({
    where: {
      OR: [
        { blockerId: userA, blockedId: userB },
        { blockerId: userB, blockedId: userA },
      ],
    },
  });
  return count > 0;
}

/** Ids of the users who have blocked this person. */
export async function getBlockerIds(blockedId: string): Promise<string[]> {
  const blocks = await prisma.userBlock.findMany({ where: { blockedId }, select: { blockerId: true } });
  return blocks.map((b) => b.blockerId);
}

/** For each given user, the ids of everyone they blocked or were blocked by. */
export async function getBlockedUserIdsFor(userIds: string[]): Promise<Map<string, Set<string>>> {
  const result = new Map(userIds.map((id) => [id, new Set<string>()]));
  const blocks = await prisma.userBlock.findMany({
    where: { OR: [{ blockerId: { in: userIds } }, { blockedId: { in: userIds } }] },
    select: { blockerId: true, blockedId: true },
  });
  for (const { blockerId, blockedId } of blocks) {
    result.get(blockerId)?.add(blockedId);
    result.get(blockedId)?.add(blockerId);
  }
  return result;
}

/** Ids of everyone this user blocked or was blocked by. */
export async function getBlockedUserIds(userId: string): Promise<string[]> {
  return Array.from((await getBlockedUserIdsFor([userId])).get(userId) ?? []);
}
