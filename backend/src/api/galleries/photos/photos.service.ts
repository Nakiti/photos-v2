import { PrismaClient } from '@prisma/client';
import config from '../../../../config/config.js';
import { broadcastNewPhoto, broadcastPhotoDeleted, broadcastPhotoUpdated } from '../../../../libs/socket.manager.js';
import { photoQueue } from '../../../../libs/queue.js';
import {v4 as uuidv4} from "uuid"
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { PutObjectCommand, DeleteObjectsCommand } from '@aws-sdk/client-s3';
import { s3Client as s3ClientV3 } from '../../../../libs/s3.js';
import { buildMediaUrl } from '../../../../libs/media.js';
import { smartThrottleNewPhoto, createNotificationRecord, sendPushNotifications } from '../../notifications/notifications.service.js';
import { checkAndRecordUpload } from '../../../../libs/rateLimiter.js';
import { redis } from '../../../../libs/redis.js';
import { createLogger } from '../../../../libs/logger.js';

const log = createLogger('photos');


export class RateLimitError extends Error {
  readonly limit: number;
  readonly currentCount: number;
  constructor(limit: number, currentCount: number) {
    super('Upload rate limit exceeded');
    this.name = 'RateLimitError';
    this.limit = limit;
    this.currentCount = currentCount;
  }
}

const prisma = new PrismaClient();

function withCloudFrontUrls(photo: { s3Key: string; thumbnailKey: string | null; [key: string]: any }) {
  return {
    ...photo,
    s3Url: buildMediaUrl(photo.s3Key),
    thumbnailUrl: photo.thumbnailKey ? buildMediaUrl(photo.thumbnailKey) : null,
  };
}

export async function listPhotos(galleryId: string, page: number, limit: number, tagId?: string, userId?: string, since?: string) {
  const skip = (page - 1) * limit;
  
  // Parallelise the two permission checks — they have no dependency on each other.
  const [gallery, membership] = await Promise.all([
    prisma.gallery.findUnique({
      where: { id: galleryId },
      select: { ownerId: true },
    }),
    userId
      ? prisma.membership.findFirst({
          where: { galleryId, userId },
          select: { role: true },
        })
      : null,
  ]);

  const isOwner = gallery?.ownerId === userId;
  const isAdmin = membership?.role === 'ADMIN';

  // Build where clause
  const where: any = { galleryId, deletedAt: null };
  if (!isOwner && !isAdmin) {
    where.visible = 'VISIBLE';
  }
  if (tagId) {
    where.photoTags = { some: { tagId } };
  }
  if (since) {
    where.createdAt = { gt: new Date(since) };
  }

  const [items, total] = await Promise.all([
    prisma.photo.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        s3Key: true,
        s3Url: true,
        thumbnailUrl: true,
        thumbnailKey: true,
        uploaderId: true,
        galleryId: true,
        visible: true,
        createdAt: true,
        photoTags: {
          select: {
            tagId: true,
            tag: {
              select: {
                id: true,
                name: true,
                color: true,
              },
            },
          },
        },
      },
      skip,
      take: limit,
    }),
    prisma.photo.count({ where }),
  ]);
  return { items: items.map(withCloudFrontUrls), total, page, limit };
}

export async function getPhotoIdsForGallery(galleryId: string) {
  const photos = await prisma.photo.findMany({
    where: { galleryId, deletedAt: null },
    select: { id: true },
  });
  return photos.map((p) => p.id);
}

/**
 * Returns photo IDs soft-deleted in this gallery at or after `since`.
 * Used by clients for delta reconciliation instead of full ID scan.
 */
export async function getDeletedPhotoIdsSince(galleryId: string, since: string) {
  const photos = await prisma.photo.findMany({
    where: {
      galleryId,
      deletedAt: { gte: new Date(since) },
    },
    select: { id: true },
  });
  return photos.map((p) => p.id);
}

export const createPresignedUploadUrls = async (galleryId: string, contentType: string, userId: string, clientId?: string) => {
  log.info({ galleryId, userId, clientId: clientId ?? 'none' }, 'presign requested');

  // Return cached response for same clientId to deduplicate rapid duplicate requests
  if (clientId) {
    const cacheKey = `presign:${clientId}`;
    const cached = await redis.get(cacheKey);
    if (cached) {
      log.info({ clientId }, 'presign cache hit');
      return JSON.parse(cached) as ReturnType<typeof buildPresignResult>;
    }
  }

  const membership = await prisma.membership.findFirst({
    where: { galleryId, userId },
  });
  if (!membership) throw new Error('Forbidden');

  const fileId = uuidv4();
  const expiresIn = 900; // 15 minutes

  // Always store as JPEG regardless of what the client sends.
  // The server enforces the content type so a client cannot influence what S3 accepts.
  const s3KeyFull = `photos/${galleryId}/${fileId}.jpg`;
  const s3KeyThumb = `thumbnails/${galleryId}/${fileId}.jpg`;

  const commandFull = new PutObjectCommand({
    Bucket: config.aws.s3Bucket,
    Key: s3KeyFull,
    ContentType: 'image/jpeg',
  });

  const commandThumb = new PutObjectCommand({
    Bucket: config.aws.s3Bucket,
    Key: s3KeyThumb,
    ContentType: 'image/jpeg',
  });

  const [presignedUrlFull, presignedUrlThumb] = await Promise.all([
    getSignedUrl(s3ClientV3, commandFull, { expiresIn }),
    getSignedUrl(s3ClientV3, commandThumb, { expiresIn }),
  ]);

  const finalUrlFull = buildMediaUrl(s3KeyFull);
  const finalUrlThumb = buildMediaUrl(s3KeyThumb);

  const result = buildPresignResult(presignedUrlFull, s3KeyFull, finalUrlFull, presignedUrlThumb, s3KeyThumb, finalUrlThumb);
  log.info({ s3KeyFull, s3KeyThumb }, 'presign generated');

  if (clientId) {
    await redis.set(`presign:${clientId}`, JSON.stringify(result), 'EX', expiresIn);
  }

  return result;
};

function buildPresignResult(
  presignedUrlFull: string, s3KeyFull: string, finalUrlFull: string,
  presignedUrlThumb: string, s3KeyThumb: string, finalUrlThumb: string,
) {
  return {
    full: { presignedUrl: presignedUrlFull, s3Key: s3KeyFull, finalUrl: finalUrlFull },
    thumb: { presignedUrl: presignedUrlThumb, s3Key: s3KeyThumb, finalUrl: finalUrlThumb },
  };
}

const PHOTO_SELECT = {
  id: true,
  galleryId: true,
  uploaderId: true,
  s3Key: true,
  s3Url: true,
  thumbnailUrl: true,
  thumbnailKey: true,
  visible: true,
  createdAt: true,
} as const;

function deleteS3ObjectsSilently(s3Key: string, thumbnailKey: string | null) {
  const objects: { Key: string }[] = [{ Key: s3Key }];
  if (thumbnailKey) objects.push({ Key: thumbnailKey });
  s3ClientV3.send(new DeleteObjectsCommand({
    Bucket: config.aws.s3Bucket!,
    Delete: { Objects: objects },
  })).catch(() => {});
}

/**
 * Creates a photo and optionally applies tags in a single transaction.
 * - Idempotent: returns the existing record if s3Key was already confirmed.
 * - Atomic rate limit: check and record in a single Redis operation (no TOCTOU).
 * - S3 cleanup: deletes orphaned objects if the DB transaction fails.
 */
export async function confirmUploadedPhoto(
  uploaderId: string,
  galleryId: string,
  s3Key: string,
  thumbnailUrl: string,
  thumbnailKey: string,
  s3Url?: string,
  tagIds?: string[],
  clientId?: string,
) {
  log.info({ galleryId, uploaderId, s3Key, clientId: clientId ?? 'none' }, 'confirm upload start');

  const resolvedS3Url = s3Url ?? buildMediaUrl(s3Key);

  // 1. Idempotency: if this s3Key was already confirmed, return the existing record.
  const existing = await prisma.photo.findUnique({
    where: { s3Key },
    select: PHOTO_SELECT,
  });
  if (existing) {
    log.info({ s3Key, photoId: existing.id }, 'confirm idempotent hit');
    return withCloudFrontUrls(existing);
  }

  // 2. Atomic rate limit: check and record in one Redis operation.
  const rateCheck = await checkAndRecordUpload(uploaderId, galleryId);
  if (!rateCheck.allowed) {
    log.warn({ uploaderId, galleryId, count: rateCheck.currentCount, limit: rateCheck.limit }, 'rate limit denied');
    throw new RateLimitError(rateCheck.limit, rateCheck.currentCount);
  }
  log.info({ uploaderId, galleryId, count: rateCheck.currentCount, limit: rateCheck.limit }, 'rate check OK');

  // 3. Persist the photo record.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let created: any;
  try {
    created = await prisma.$transaction(async (tx) => {
      const photo = await tx.photo.create({
        data: {
          galleryId,
          uploaderId,
          s3Key,
          s3Url: resolvedS3Url,
          thumbnailUrl: thumbnailUrl ?? null,
          thumbnailKey: thumbnailKey ?? null,
          visible: 'VISIBLE' as any,
        },
        select: PHOTO_SELECT,
      });

      await tx.gallery.update({
        where: { id: galleryId },
        data: {
          lastPhotoAt: photo.createdAt,
          photoCount: { increment: 1 },
        },
      });

      if (tagIds && tagIds.length > 0) {
        const uniqueTagIds = Array.from(new Set(tagIds));
        const validTags = await tx.tag.findMany({
          where: { id: { in: uniqueTagIds }, galleryId },
          select: { id: true },
        });
        if (validTags.length > 0) {
          await tx.photoTag.createMany({
            data: validTags.map((t) => ({ photoId: photo.id, tagId: t.id })),
            skipDuplicates: true,
          });
        }
      }

      return photo;
    });
  } catch (err: any) {
    // Narrow race: another concurrent confirm with same s3Key beat us between step 1 and 3.
    if (err?.code === 'P2002') {
      const raceWinner = await prisma.photo.findUnique({
        where: { s3Key },
        select: PHOTO_SELECT,
      });
      if (raceWinner) return withCloudFrontUrls(raceWinner);
    }

    // Transaction failed for other reasons: clean up the orphaned S3 objects.
    deleteS3ObjectsSilently(s3Key, thumbnailKey);
    throw err;
  }

  log.info({ photoId: created!.id, galleryId }, 'photo confirmed');

  // 4. Post-transaction: broadcast and notifications.
  broadcastNewPhoto(galleryId, {
    id: created!.id,
    galleryId: created!.galleryId,
    uploaderId: created!.uploaderId,
    ...(clientId !== undefined ? { clientId } : {}),
  });
  log.info({ galleryId, photoId: created!.id, clientId: clientId ?? 'none' }, 'broadcast sent');

  const [uploader, gallery] = await Promise.all([
    prisma.user.findUnique({
      where: { id: uploaderId },
      select: { name: true, handle: true },
    }),
    prisma.gallery.findUnique({
      where: { id: galleryId },
      select: { name: true },
    }),
  ]);

  const uploaderName = (uploader?.name || uploader?.handle || 'A user') as string;
  const galleryName = (gallery?.name || '') as string;

  smartThrottleNewPhoto(galleryId, uploaderId, uploaderName, galleryName, created!.id).catch(err =>
    log.error({ err, galleryId }, 'smartThrottleNewPhoto failed')
  );

  return withCloudFrontUrls(created!);
}

export async function deletePhoto(requesterId: string, galleryId: string, photoId: string) {
  const photo = await prisma.photo.findUnique({
    where: { id: photoId },
    select: {
      id: true, galleryId: true, uploaderId: true, s3Key: true, thumbnailKey: true, deletedAt: true,
      gallery: { select: { ownerId: true, deletePermission: true } },
    },
  });
  if (!photo || photo.galleryId !== galleryId || photo.deletedAt !== null) return false;
  const isOwner = photo.gallery.ownerId === requesterId;
  // Authors may delete their own photos only when the gallery setting allows it.
  const isPermittedAuthor =
    photo.uploaderId === requesterId && photo.gallery.deletePermission === 'ADMINS_AUTHORS';
  if (!isOwner && !isPermittedAuthor) {
    const membership = await prisma.membership.findUnique({
      where: { userId_galleryId: { userId: requesterId, galleryId } },
      select: { role: true },
    });
    if (membership?.role !== 'ADMIN') return false;
  }

  const deleted = await prisma.$transaction(async (tx) => {
    const { count } = await tx.photo.updateMany({
      where: { id: photoId, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    if (count === 0) return false;
    await tx.photoLike.deleteMany({ where: { photoId } });
    await tx.photoTag.deleteMany({ where: { photoId } });
    await tx.gallery.update({
      where: { id: galleryId },
      data: { photoCount: { decrement: 1 } },
    });
    return true;
  });

  if (!deleted) return false;
  broadcastPhotoDeleted(galleryId, photoId);

  // Remove the files in the background, with retries. The photo is already gone
  // for users, so a queue outage must not fail the request.
  photoQueue.add(
    'delete-photo-files',
    { photoId, galleryId, keys: [photo.s3Key, photo.thumbnailKey].filter(Boolean) },
    { attempts: 8, backoff: { type: 'exponential', delay: 30_000 }, removeOnComplete: true },
  ).catch(err => log.error({ err, photoId, galleryId }, 'failed to queue photo file deletion'));

  return true;
}

export async function getMyLikedPhotoIds(userId: string, galleryId: string): Promise<string[]> {
  const likes = await prisma.photoLike.findMany({
    where: { userId, photo: { galleryId, deletedAt: null } },
    select: { photoId: true },
  });
  return likes.map(l => l.photoId);
}

/**
 * Update photo visibility status. Only allowed for gallery owner or admin.
 */

export async function getPhotoLikeStatus(userId: string, galleryId: string, photoId: string) {
  const [membership, photo] = await Promise.all([
    prisma.membership.findFirst({ where: { galleryId, userId } }),
    prisma.photo.findFirst({ where: { id: photoId, galleryId }, select: { id: true } }),
  ]);
  if (!membership) throw new Error('Forbidden');
  if (!photo) throw new Error('Not found');

  const [like, likeCount] = await Promise.all([
    prisma.photoLike.findUnique({ where: { photoId_userId: { photoId, userId } } }),
    prisma.photoLike.count({ where: { photoId } }),
  ]);
  return { liked: !!like, likeCount };
}

export async function likePhoto(userId: string, galleryId: string, photoId: string) {
  const membership = await prisma.membership.findFirst({
    where: { galleryId, userId },
  });
  if (!membership) throw new Error('Forbidden');

  const photo = await prisma.photo.findFirst({
    where: { id: photoId, galleryId },
    select: { id: true, uploaderId: true, thumbnailUrl: true },
  });
  if (!photo) throw new Error('Not found');

  await prisma.photoLike.upsert({
    where: { photoId_userId: { photoId, userId } },
    update: {},
    create: { photoId, userId },
  });

  const likeCount = await prisma.photoLike.count({ where: { photoId } });

  // Notify the photo uploader (not if they liked their own photo)
  if (photo.uploaderId !== userId) {
    const liker = await prisma.user.findUnique({
      where: { id: userId },
      select: { name: true, handle: true },
    });
    const likerName = liker?.name || liker?.handle || 'Someone';

    // Always create an in-app notification record
    await createNotificationRecord(
      photo.uploaderId,
      userId,
      'LIKE',
      { likerName, thumbnailUrl: photo.thumbnailUrl, galleryId },
      photoId,
      'photo'
    );

    // Dedup: only send push notification once per user per photo per hour
    const dedupKey = `like:notif:${photoId}:${userId}`;
    const alreadyNotified = await redis.set(dedupKey, '1', 'EX', 3600, 'NX');
    if (alreadyNotified === 'OK') {
      const devices = await prisma.device.findMany({
        where: { userId: photo.uploaderId },
        select: { token: true },
      });
      if (devices.length > 0) {
        const invalidTokens = await sendPushNotifications(
          devices.map((d) => d.token),
          'New Like',
          `${likerName} liked your photo`,
          { type: 'LIKE', photoId, galleryId }
        );
        if (invalidTokens.length > 0) {
          log.warn({ count: invalidTokens.length }, 'removing invalid device tokens');
          await prisma.device.deleteMany({ where: { token: { in: invalidTokens } } });
        }
      }
    }
  }

  return { liked: true, likeCount };
}

export async function unlikePhoto(userId: string, galleryId: string, photoId: string) {
  const [membership, photo] = await Promise.all([
    prisma.membership.findFirst({ where: { galleryId, userId } }),
    prisma.photo.findFirst({ where: { id: photoId, galleryId }, select: { id: true } }),
  ]);
  if (!membership) throw new Error('Forbidden');
  if (!photo) throw new Error('Not found');

  await prisma.photoLike.deleteMany({ where: { photoId, userId } });
  const likeCount = await prisma.photoLike.count({ where: { photoId } });
  return { liked: false, likeCount };
}





