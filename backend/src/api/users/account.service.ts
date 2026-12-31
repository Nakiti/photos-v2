import { Prisma } from '@prisma/client';
import { prisma } from '../../../libs/prisma.js';
import bcrypt from 'bcryptjs';
import { broadcastPhotoDeleted, disconnectUser } from '../../../libs/socket.manager.js';
import { ownedImageKey, photoFileKeys, queueStoredFileDeletion } from '../../../libs/storedFiles.js';
import { createLogger } from '../../../libs/logger.js';
import { invalidateUserCache } from '../../middleware/auth.middleware.js';
import { clearPasswordReset, revokeAllUserTokens } from '../auth/auth.service.js';
import { deleteGalleryRows } from '../galleries/galleries.service.js';

const log = createLogger('account');

const MAX_ATTEMPTS = 3;

// The member who takes over: an ADMIN if there is one, then whoever joined first.
// MySQL sorts enums by declaration order, and ADMIN is declared first.
const SUCCESSOR_ORDER = [
  { role: 'asc' },
  { joinedAt: 'asc' },
  { id: 'asc' },
] satisfies Prisma.MembershipOrderByWithRelationInput[];

/**
 * Permanently deletes a user's account after checking their password.
 * Returns false when the password is wrong.
 *
 * - Owned galleries and groups go to another member, or are deleted if there is none.
 * - The user's photos become tombstones without an uploader, so that other members'
 *   clients still learn of the deletion through /photos/changes.
 * - Everything else (memberships, likes, devices, notifications) cascades from the User row.
 */
export async function deleteAccount(userId: string, password: string): Promise<boolean> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { password: true, email: true } });
  if (!user) return true; // already deleted by a concurrent request
  if (!(await bcrypt.compare(password, user.password))) return false;

  const { fileKeys, changedPhotos } = await deleteAccountRows(userId);

  // The account is gone from here on, so nothing below may fail the request.
  invalidateUserCache(userId);
  disconnectUser(userId);
  // One event per gallery is enough: it makes each client sync, which returns the rest.
  for (const { galleryId, photoId } of changedPhotos) broadcastPhotoDeleted(galleryId, photoId);
  queueStoredFileDeletion(fileKeys);
  // Leftover tokens can't be used without the User row, so this is only tidying up.
  await Promise.all([revokeAllUserTokens(userId), clearPasswordReset(user.email)])
    .catch(err => log.error({ err, userId }, 'failed to clear tokens of deleted account'));

  log.info({ userId, files: fileKeys.length }, 'account deleted');
  return true;
}

type DeletedRows = {
  fileKeys: string[];
  /** One deleted photo for each surviving gallery that lost any. */
  changedPhotos: { galleryId: string; photoId: string }[];
};

async function deleteAccountRows(userId: string): Promise<DeletedRows> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await prisma.$transaction(tx => deleteAccountInTransaction(tx, userId), {
        // Every read must see rows committed while we waited for a lock.
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
        maxWait: 10_000,
        timeout: 30_000,
      });
    } catch (err) {
      if (attempt >= MAX_ATTEMPTS || !isDeadlock(err)) throw err;
      log.warn({ userId, attempt }, 'account deletion hit a deadlock, retrying');
    }
  }
}

function isDeadlock(err: unknown): boolean {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError)) return false;
  // P2034 is Prisma's code; raw queries report MySQL's own (1213) inside P2010.
  return err.code === 'P2034' || (err.code === 'P2010' && String(err.meta?.code) === '1213');
}

async function deleteAccountInTransaction(tx: Prisma.TransactionClient, userId: string): Promise<DeletedRows> {
  // Locking the user stops their uploads, joins and ownership transfers: inserting a
  // row that references a user needs a shared lock on it.
  const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM User WHERE id = ${userId} FOR UPDATE`;
  if (locked.length === 0) return { fileKeys: [], changedPhotos: [] };

  const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { avatarUrl: true } });
  const fileKeys = ownedImageKey(user.avatarUrl, `avatars/${userId}-`);

  fileKeys.push(...(await leaveGalleries(tx, userId)));
  fileKeys.push(...(await leaveCommunities(tx, userId)));

  // Owned galleries that were deleted took their photos with them; these are the rest.
  const photos = await tx.photo.findMany({
    where: { uploaderId: userId },
    select: { id: true, galleryId: true, s3Key: true, thumbnailKey: true, deletedAt: true },
  });
  fileKeys.push(...photoFileKeys(photos));

  const livePhotoByGallery = new Map(photos.filter(p => p.deletedAt === null).map(p => [p.galleryId, p.id]));
  for (const galleryId of livePhotoByGallery.keys()) {
    const remaining = await tx.photo.aggregate({
      where: { galleryId, deletedAt: null, uploaderId: { not: userId } },
      _count: { _all: true },
      _max: { createdAt: true },
    });
    await tx.gallery.update({
      where: { id: galleryId },
      data: { photoCount: remaining._count._all, lastPhotoAt: remaining._max.createdAt },
    });
  }

  await tx.photoLike.deleteMany({ where: { photo: { uploaderId: userId } } });
  await tx.photoTag.deleteMany({ where: { photo: { uploaderId: userId } } });
  // Near the end on purpose: the sync cursor only re-reads the last few seconds, so
  // little time may pass between setting updatedAt here and the commit.
  await tx.photo.updateMany({
    where: { uploaderId: userId, deletedAt: null },
    data: { deletedAt: new Date() },
  });

  await tx.user.delete({ where: { id: userId } });

  return {
    fileKeys,
    changedPhotos: Array.from(livePhotoByGallery, ([galleryId, photoId]) => ({ galleryId, photoId })),
  };
}

/** Hands over or deletes owned galleries and corrects member counts. Returns files to delete. */
async function leaveGalleries(tx: Prisma.TransactionClient, userId: string): Promise<string[]> {
  const involved = await tx.gallery.findMany({
    where: {
      OR: [{ ownerId: userId }, { memberships: { some: { userId } } }, { photos: { some: { uploaderId: userId } } }],
    },
    select: { id: true },
  });
  if (involved.length === 0) return [];
  const ids = involved.map(g => g.id);
  // Holds back joins, uploads and deletions in these galleries until we commit.
  await tx.$queryRaw`SELECT id FROM Gallery WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;

  const fileKeys: string[] = [];
  const owned = await tx.gallery.findMany({
    where: { ownerId: userId },
    select: { id: true, communityId: true, iconUrl: true },
  });
  for (const gallery of owned) {
    const successor = await tx.membership.findFirst({
      where: { galleryId: gallery.id, userId: { not: userId } },
      orderBy: SUCCESSOR_ORDER,
      select: { id: true, userId: true },
    });
    if (!successor) {
      fileKeys.push(...(await deleteGalleryRows(tx, gallery)));
      continue;
    }
    await tx.gallery.update({ where: { id: gallery.id }, data: { ownerId: successor.userId } });
    await tx.membership.update({ where: { id: successor.id }, data: { role: 'ADMIN' } });
  }

  await tx.gallery.updateMany({
    where: { memberships: { some: { userId } } },
    data: { memberCount: { decrement: 1 } },
  });
  return fileKeys;
}

/** The same for communities. Galleries of a deleted community stay, without a community. */
async function leaveCommunities(tx: Prisma.TransactionClient, userId: string): Promise<string[]> {
  const involved = await tx.community.findMany({
    where: { OR: [{ ownerId: userId }, { memberships: { some: { userId } } }] },
    select: { id: true },
  });
  if (involved.length === 0) return [];
  const ids = involved.map(c => c.id);
  await tx.$queryRaw`SELECT id FROM Community WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;

  const fileKeys: string[] = [];
  const owned = await tx.community.findMany({ where: { ownerId: userId }, select: { id: true, iconUrl: true } });
  for (const community of owned) {
    const successor = await tx.communityMembership.findFirst({
      where: { communityId: community.id, userId: { not: userId } },
      orderBy: SUCCESSOR_ORDER,
      select: { id: true, userId: true },
    });
    if (!successor) {
      fileKeys.push(...ownedImageKey(community.iconUrl, `community-icons/${community.id}/`));
      await tx.community.delete({ where: { id: community.id } });
      continue;
    }
    await tx.community.update({ where: { id: community.id }, data: { ownerId: successor.userId } });
    await tx.communityMembership.update({ where: { id: successor.id }, data: { role: 'ADMIN' } });
  }

  await tx.community.updateMany({
    where: { memberships: { some: { userId } } },
    data: { memberCount: { decrement: 1 } },
  });
  return fileKeys;
}
