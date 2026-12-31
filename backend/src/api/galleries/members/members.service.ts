import { PrismaClient } from '@prisma/client';
import { withGalleryLock } from '../../../../libs/galleryLock.js';
import { getBlockerIds } from '../../users/blocks/blocks.service.js';

const prisma = new PrismaClient();

/**
 * Create or ensure a membership exists for a user in a gallery.
 * Uses an upsert to avoid duplicates.
 */
export async function addMember(galleryId: string, userIdToAdd: string) {
  return withGalleryLock(prisma, galleryId, async (tx) => {
    const existing = await tx.membership.findUnique({
      where: { userId_galleryId: { userId: userIdToAdd, galleryId } },
    });

    const membership = await tx.membership.upsert({
      where: { userId_galleryId: { userId: userIdToAdd, galleryId } },
      update: {},
      create: ({ userId: userIdToAdd, galleryId, role: 'MEMBER' } as unknown) as any,
    });

    if (!existing) {
      await tx.gallery.update({
        where: { id: galleryId },
        data: { memberCount: { increment: 1 } },
      });
    }

    return membership;
  });
}

/**
 * Remove a user membership from a gallery. Returns null if there is none.
 */
export async function removeMember(galleryId: string, userIdToRemove: string) {
  return withGalleryLock(prisma, galleryId, async (tx) => {
    const existing = await tx.membership.findUnique({
      where: { userId_galleryId: { userId: userIdToRemove, galleryId } },
    });
    if (!existing) return null;

    const membership = await tx.membership.delete({
      where: { userId_galleryId: { userId: userIdToRemove, galleryId } },
    });

    await tx.gallery.update({
      where: { id: galleryId },
      data: { memberCount: { decrement: 1 } },
    });

    return membership;
  });
}

/**
 * Fetch all user IDs that are members of the specified gallery.
 */
export async function getMemberUserIdsForGallery(galleryId: string) {
  const memberships = await prisma.membership.findMany({
    where: { galleryId },
    select: { userId: true },
  });
  return memberships.map((m) => m.userId);
}

/**
 * Fetch all members for a gallery.
 */
export async function getMembers(galleryId: string) {
  const memberships = await prisma.membership.findMany({
    where: { galleryId },
    include: { user: true },
    orderBy: { joinedAt: 'desc' },
  });
  return memberships.map((m) => ({
    user: {
      id: m.user.id,
      name: m.user.name ?? undefined,
      avatarUrl: m.user.avatarUrl ?? undefined,
      handle: (m.user as any).handle,
    },
    membership: {
      id: m.id,
      joinedAt: m.joinedAt.toISOString(),
      role: (m.role as any),
      isMuted: m.isMuted,
    },
  }));
}

/**
 * Get a user's membership for a gallery, if any.
 */
export async function getMembership(userId: string, galleryId: string) {
  return prisma.membership.findUnique({
    where: { userId_galleryId: { userId, galleryId } },
  });
}

/**
 * Check if a user owns the gallery.
 */
export async function isOwner(userId: string, galleryId: string) {
  const gallery = await prisma.gallery.findUnique({
    where: { id: galleryId },
    select: { ownerId: true },
  });
  return gallery?.ownerId === userId;
}

/**
 * Check if a user is the owner of the gallery or an accepted admin.
 */
export async function isAdminOrOwner(userId: string, galleryId: string) {
  const gallery = await prisma.gallery.findUnique({
    where: { id: galleryId },
    select: { ownerId: true },
  });
  if (!gallery) return false;
  if (gallery.ownerId === userId) return true;
  const membership = (await prisma.membership.findUnique({
    where: { userId_galleryId: { userId, galleryId } },
    select: { role: true } as any,
  })) as any;
  return !!membership && membership.role === 'ADMIN';
}

/**
 * Create a membership for a user joining a gallery.
 */
export async function joinGallery(galleryId: string, userId: string) {
  return withGalleryLock(prisma, galleryId, async (tx) => {
    const existing = await tx.membership.findUnique({
      where: { userId_galleryId: { userId, galleryId } },
    });

    const membership = await tx.membership.upsert({
      where: { userId_galleryId: { userId, galleryId } },
      update: {},
      create: ({ userId, galleryId, role: 'MEMBER' } as unknown) as any,
    });

    if (!existing) {
      await tx.gallery.update({
        where: { id: galleryId },
        data: { memberCount: { increment: 1 } },
      });
    }

    return membership;
  });
}

/**
 * Leave a gallery (delete membership) for a user.
 */
export async function leaveGallery(galleryId: string, userId: string) {
  try {
    return await withGalleryLock(prisma, galleryId, async (tx) => {
      const existing = await tx.membership.findUnique({
        where: { userId_galleryId: { userId, galleryId } },
      });

      await tx.membership.delete({ where: { userId_galleryId: { userId, galleryId } } });

      if (existing) {
        await tx.gallery.update({
          where: { id: galleryId },
          data: { memberCount: { decrement: 1 } },
        });
      }

      return true;
    });
  } catch {
    return false;
  }
}

/**
 * Promote a member to admin (admin only). Returns null if they are not a member.
 */
export async function promoteMember(galleryId: string, targetUserId: string) {
  const existing = await getMembership(targetUserId, galleryId);
  if (!existing) return null;
  return prisma.membership.update({
    where: { userId_galleryId: { userId: targetUserId, galleryId } },
    data: ({ role: 'ADMIN' } as unknown) as any,
  });
}

/**
 * Update the current user's membership preferences for a gallery.
 * Returns null if the membership does not exist.
 */
export async function updateMyMembership(
  galleryId: string,
  userId: string,
  data: { isMuted: boolean }
) {
  const existing = await prisma.membership.findUnique({
    where: { userId_galleryId: { userId, galleryId } },
    select: { id: true },
  });
  if (!existing) return null;
  return prisma.membership.update({
    where: { userId_galleryId: { userId, galleryId } },
    data: ({ isMuted: data.isMuted } as unknown) as any,
  });
}

/**
 * Add all members from a community to a gallery, except those who have blocked
 * the person adding them.
 */
export async function addCommunityMembersToGallery(
  galleryId: string,
  communityId: string,
  requesterId: string
) {
  const communityMemberships = await prisma.communityMembership.findMany({
    where: { communityId },
    select: { userId: true },
  });

  if (communityMemberships.length === 0) {
    return { addedCount: 0, errors: [] };
  }

  const blockerIds = new Set(await getBlockerIds(requesterId));
  const userIds = communityMemberships.map((m) => m.userId).filter((id) => !blockerIds.has(id));

  return withGalleryLock(prisma, galleryId, async (tx) => {
    const existingMemberships = await tx.membership.findMany({
      where: { galleryId, userId: { in: userIds } },
      select: { userId: true },
    });

    const existingUserIds = new Set(existingMemberships.map((m) => m.userId));
    const newUserIds = userIds.filter((id) => !existingUserIds.has(id));

    if (newUserIds.length === 0) {
      return { addedCount: 0, errors: [] };
    }

    await tx.membership.createMany({
      data: newUserIds.map((userId) => ({
        userId,
        galleryId,
        role: 'MEMBER',
      }) as any),
      skipDuplicates: true,
    });

    await tx.gallery.update({
      where: { id: galleryId },
      data: { memberCount: { increment: newUserIds.length } },
    });

    return { addedCount: newUserIds.length, errors: [] };
  });
}
