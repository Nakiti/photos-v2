import { PrismaClient } from '@prisma/client';
import config from '../../../../config/config.js';
import { broadcastNewPhoto, broadcastPhotoDeleted, broadcastPhotoUpdated } from '../../../../libs/socket.manager.js';
import { photoQueue } from '../../../../libs/queue.js';
import {v4 as uuidv4} from "uuid"
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { PutObjectCommand, DeleteObjectsCommand, HeadObjectCommand } from '@aws-sdk/client-s3';
import { s3Client as s3ClientV3 } from '../../../../libs/s3.js';
import { buildMediaUrl } from '../../../../libs/media.js';
import { smartThrottleNewPhoto, createNotificationRecord, sendPushNotifications } from '../../notifications/notifications.service.js';
import { checkAndRecordUpload } from '../../../../libs/rateLimiter.js';
import { redis } from '../../../../libs/redis.js';
import { withGalleryLock } from '../../../../libs/galleryLock.js';
import { createLogger } from '../../../../libs/logger.js';
import { MAX_FILE_SIZE_BYTES } from './photos.validation.js';
import { isBlockedBetween } from '../../users/blocks/blocks.service.js';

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

/** A confirm request that can't succeed as sent. The controller maps it to `status` + `code`. */
export class UploadError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'UploadError';
    this.status = status;
    this.code = code;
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
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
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

export class InvalidCursorError extends Error {
  constructor() {
    super('Invalid cursor');
    this.name = 'InvalidCursorError';
  }
}

// Rows become visible at commit, slightly after their updatedAt was assigned. The
// cursor handed out at the end of a sync therefore trails the sync's start by this
// much, so late commits are re-read next time. Clients apply changes idempotently.
const CHANGES_OVERLAP_MS = 10_000;

interface ChangesCursor {
  updatedAt: number;
  id: string;
  // Set only between pages of one sync: when that sync read its first page.
  startedAt?: number;
}

function encodeChangesCursor({ updatedAt, id, startedAt }: ChangesCursor): string {
  return Buffer.from(JSON.stringify([updatedAt, id, startedAt ?? null])).toString('base64url');
}

function decodeChangesCursor(cursor: string): ChangesCursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw new InvalidCursorError();
  }
  const isTimestamp = (v: unknown): v is number =>
    Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= 253402300799999; // year 9999
  if (!Array.isArray(parsed) || parsed.length !== 3) throw new InvalidCursorError();
  const [updatedAt, id, startedAt] = parsed;
  if (!isTimestamp(updatedAt) || typeof id !== 'string' || (startedAt !== null && !isTimestamp(startedAt))) {
    throw new InvalidCursorError();
  }
  return { updatedAt, id, ...(startedAt !== null ? { startedAt } : {}) };
}

/**
 * Returns everything that changed in a gallery after `cursor` (created, re-tagged,
 * deleted), oldest change first. Without a cursor it starts from the beginning.
 * Pass `nextCursor` back until `hasMore` is false, then keep it for the next sync.
 */
export async function listPhotoChanges(galleryId: string, userId: string, cursor: string | undefined, limit: number) {
  const now = Date.now();
  const after = cursor !== undefined ? decodeChangesCursor(cursor) : undefined;
  const startedAt = after?.startedAt ?? now;

  const [gallery, membership] = await Promise.all([
    prisma.gallery.findUnique({ where: { id: galleryId }, select: { ownerId: true } }),
    prisma.membership.findFirst({ where: { galleryId, userId }, select: { role: true } }),
  ]);
  const canSeeAll = gallery?.ownerId === userId || membership?.role === 'ADMIN';

  const where: any = { galleryId };
  if (!canSeeAll) where.visible = 'VISIBLE';
  if (after) {
    const updatedAt = new Date(after.updatedAt);
    where.OR = [{ updatedAt: { gt: updatedAt } }, { updatedAt, id: { gt: after.id } }];
  }

  const rows = await prisma.photo.findMany({
    where,
    orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
    select: {
      ...PHOTO_SELECT,
      updatedAt: true,
      deletedAt: true,
      photoTags: { select: { tagId: true, tag: { select: { id: true, name: true, color: true } } } },
    },
    take: limit + 1,
  });

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const last = page[page.length - 1];

  let next: ChangesCursor;
  if (last && hasMore) {
    next = { updatedAt: last.updatedAt.getTime(), id: last.id, startedAt };
  } else {
    const end = last
      ? { updatedAt: last.updatedAt.getTime(), id: last.id }
      : { updatedAt: after?.updatedAt ?? 0, id: after?.id ?? '' };
    const overlapFrom = Math.max(0, startedAt - CHANGES_OVERLAP_MS);
    next = end.updatedAt > overlapFrom ? { updatedAt: overlapFrom, id: '' } : end;
  }

  return {
    photos: page.filter((p) => p.deletedAt === null).map(({ deletedAt: _deletedAt, ...p }) => withCloudFrontUrls(p)),
    deletedIds: page.filter((p) => p.deletedAt !== null).map((p) => p.id),
    nextCursor: encodeChangesCursor(next),
    hasMore,
  };
}

const PRESIGN_URL_TTL_SECONDS = 900; // 15 minutes
// Kept well below the URL lifetime so a cached URL always has 10+ minutes left.
const PRESIGN_CACHE_TTL_SECONDS = 300;

const UUID_PATTERN = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const FILE_NAME_REGEX = new RegExp(`^${UUID_PATTERN}\\.jpg$`);

/** Object keys carry the gallery and uploader, so confirm can check ownership from the key alone. */
function buildUploadKeys(galleryId: string, userId: string, fileName: string) {
  return {
    s3Key: `photos/${galleryId}/${userId}/${fileName}`,
    thumbnailKey: `thumbnails/${galleryId}/${userId}/${fileName}`,
  };
}

/** Throws unless both keys are a matching pair issued to this user for this gallery. */
function assertOwnUploadKeys(galleryId: string, userId: string, s3Key: string, thumbnailKey: string) {
  const fileName = s3Key.slice(s3Key.lastIndexOf('/') + 1);
  const expected = buildUploadKeys(galleryId, userId, fileName);
  if (!FILE_NAME_REGEX.test(fileName) || s3Key !== expected.s3Key || thumbnailKey !== expected.thumbnailKey) {
    throw new UploadError(400, 'INVALID_UPLOAD_KEY', 'Upload keys were not issued for this user and gallery');
  }
}

export const createPresignedUploadUrls = async (galleryId: string, contentType: string, userId: string, clientId?: string) => {
  log.info({ galleryId, userId, clientId: clientId ?? 'none' }, 'presign requested');

  const membership = await prisma.membership.findFirst({
    where: { galleryId, userId },
  });
  if (!membership) throw new Error('Forbidden');

  // Return cached response for same clientId to deduplicate rapid duplicate requests.
  // Scoped to the user and gallery: clientId is visible to other gallery members.
  const cacheKey = clientId ? `presign:v2:${userId}:${galleryId}:${clientId}` : null;
  if (cacheKey) {
    const cached = await redis.get(cacheKey);
    if (cached) {
      log.info({ clientId }, 'presign cache hit');
      return JSON.parse(cached) as ReturnType<typeof buildPresignResult>;
    }
  }

  const expiresIn = PRESIGN_URL_TTL_SECONDS;

  // Always store as JPEG regardless of what the client sends.
  // The server enforces the content type so a client cannot influence what S3 accepts.
  const { s3Key: s3KeyFull, thumbnailKey: s3KeyThumb } = buildUploadKeys(galleryId, userId, `${uuidv4()}.jpg`);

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

  if (cacheKey) {
    await redis.set(cacheKey, JSON.stringify(result), 'EX', PRESIGN_CACHE_TTL_SECONDS);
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

const EXISTING_PHOTO_SELECT = { ...PHOTO_SELECT, deletedAt: true } as const;

/** True if this user's upload with this clientId already became a photo in the gallery. */
export async function isUploadConfirmed(uploaderId: string, galleryId: string, clientId: string): Promise<boolean> {
  const photo = await prisma.photo.findUnique({
    where: { uploaderId_clientId: { uploaderId, clientId } },
    select: { galleryId: true },
  });
  return photo?.galleryId === galleryId;
}

/**
 * Finds the photo an earlier confirm of this upload created, by s3Key or by clientId
 * (a retry after the presign cache expires has new keys but the same clientId).
 * Assumes the keys passed assertOwnUploadKeys. Returns null if there is none.
 */
async function findConfirmedPhoto(
  uploaderId: string,
  galleryId: string,
  s3Key: string,
  thumbnailKey: string,
  clientId?: string,
) {
  const photo =
    (await prisma.photo.findUnique({ where: { s3Key }, select: EXISTING_PHOTO_SELECT })) ??
    (clientId
      ? await prisma.photo.findUnique({
          where: { uploaderId_clientId: { uploaderId, clientId } },
          select: EXISTING_PHOTO_SELECT,
        })
      : null);
  if (!photo) return null;

  if (photo.uploaderId !== uploaderId || photo.galleryId !== galleryId) {
    throw new UploadError(409, 'UPLOAD_CONFLICT', 'This upload was already used for another photo');
  }

  // The objects just uploaded are redundant unless they are the ones a live photo uses.
  if (photo.deletedAt !== null || photo.s3Key !== s3Key) deleteS3ObjectsSilently(s3Key, thumbnailKey);

  if (photo.deletedAt !== null) {
    throw new UploadError(410, 'PHOTO_DELETED', 'This photo was already uploaded and then deleted');
  }
  const { deletedAt: _deletedAt, ...rest } = photo;
  return rest;
}

/** Size of an object in bytes, or null if it doesn't exist. */
async function getObjectSize(key: string): Promise<number | null> {
  try {
    const head = await s3ClientV3.send(new HeadObjectCommand({ Bucket: config.aws.s3Bucket!, Key: key }));
    return head.ContentLength ?? 0;
  } catch (err: any) {
    if (err?.name === 'NotFound' || err?.$metadata?.httpStatusCode === 404) return null;
    throw err;
  }
}

/** Throws unless both objects are in S3, non-empty and within the size limit. */
async function assertObjectsUploaded(s3Key: string, thumbnailKey: string) {
  const [fullSize, thumbSize] = await Promise.all([getObjectSize(s3Key), getObjectSize(thumbnailKey)]);
  if (!fullSize || !thumbSize) {
    throw new UploadError(409, 'UPLOAD_NOT_FOUND', 'The photo has not finished uploading');
  }
  if (fullSize > MAX_FILE_SIZE_BYTES || thumbSize > MAX_FILE_SIZE_BYTES) {
    deleteS3ObjectsSilently(s3Key, thumbnailKey);
    throw new UploadError(413, 'UPLOAD_TOO_LARGE', 'File size must be under 50 MB');
  }
}

/**
 * Creates a photo and optionally applies tags in a single transaction.
 * - Only accepts keys issued to this user for this gallery; URLs are derived from them.
 * - Idempotent: returns the existing record if this s3Key or clientId was already confirmed.
 * - Verifies both objects exist in S3 before saving anything.
 * - Atomic rate limit: check and record in a single Redis operation (no TOCTOU).
 * - S3 cleanup: deletes orphaned objects if the DB transaction definitely failed.
 */
export async function confirmUploadedPhoto(
  uploaderId: string,
  galleryId: string,
  s3Key: string,
  thumbnailKey: string,
  tagIds?: string[],
  clientId?: string,
) {
  log.info({ galleryId, uploaderId, s3Key, clientId: clientId ?? 'none' }, 'confirm upload start');

  assertOwnUploadKeys(galleryId, uploaderId, s3Key, thumbnailKey);

  // 1. Idempotency: if this upload was already confirmed, return the existing record.
  const existing = await findConfirmedPhoto(uploaderId, galleryId, s3Key, thumbnailKey, clientId);
  if (existing) {
    log.info({ s3Key, photoId: existing.id }, 'confirm idempotent hit');
    return withCloudFrontUrls(existing);
  }

  await assertObjectsUploaded(s3Key, thumbnailKey);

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
    created = await withGalleryLock(prisma, galleryId, async (tx) => {
      const photo = await tx.photo.create({
        data: {
          galleryId,
          uploaderId,
          s3Key,
          s3Url: buildMediaUrl(s3Key),
          thumbnailUrl: buildMediaUrl(thumbnailKey),
          thumbnailKey,
          clientId: clientId ?? null,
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
    // The row may exist anyway: a concurrent confirm beat us (P2002), or the commit went
    // through but its response was lost. If this lookup fails too, the outcome is unknown,
    // so keep the objects rather than risk deleting a saved photo's files.
    let saved: Awaited<ReturnType<typeof findConfirmedPhoto>>;
    try {
      saved = await findConfirmedPhoto(uploaderId, galleryId, s3Key, thumbnailKey, clientId);
    } catch (lookupErr) {
      if (lookupErr instanceof UploadError) throw lookupErr;
      log.error({ err: lookupErr, s3Key }, 'could not verify failed confirm, keeping S3 objects');
      throw err;
    }

    if (!saved) {
      // Definitely not saved: clean up the orphaned S3 objects.
      deleteS3ObjectsSilently(s3Key, thumbnailKey);
      throw err;
    }
    // Lost to a concurrent confirm, which does its own broadcast.
    if (err?.code === 'P2002') return withCloudFrontUrls(saved);
    // Our own commit succeeded: carry on to the broadcast.
    created = saved;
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

  const deleted = await withGalleryLock(prisma, galleryId, async (tx) => {
    const { count } = await tx.photo.updateMany({
      where: { id: photoId, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    if (count === 0) return false;
    await tx.photoLike.deleteMany({ where: { photoId } });
    await tx.photoTag.deleteMany({ where: { photoId } });
    const newest = await tx.photo.findFirst({
      where: { galleryId, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    await tx.gallery.update({
      where: { id: galleryId },
      data: { photoCount: { decrement: 1 }, lastPhotoAt: newest?.createdAt ?? null },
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
    where: { id: photoId, galleryId, deletedAt: null },
    select: { id: true, uploaderId: true, thumbnailUrl: true },
  });
  if (!photo) throw new Error('Not found');

  const { count: newLikes } = await prisma.photoLike.createMany({
    data: [{ photoId, userId }],
    skipDuplicates: true,
  });

  const likeCount = await prisma.photoLike.count({ where: { photoId } });

  // Notify the photo uploader (not if they liked their own photo, had already liked it,
  // or deleted their account, or if either blocked the other)
  if (
    newLikes > 0 && photo.uploaderId && photo.uploaderId !== userId &&
    !(await isBlockedBetween(photo.uploaderId, userId))
  ) {
    const liker = await prisma.user.findUnique({
      where: { id: userId },
      select: { name: true, handle: true },
    });
    const likerName = liker?.name || liker?.handle || 'Someone';

    // One in-app notification per user per photo, even after unliking and liking again
    const existing = await prisma.notification.findFirst({
      where: { recipientId: photo.uploaderId, actorId: userId, type: 'LIKE', referenceId: photoId },
      select: { id: true },
    });
    if (!existing) {
      await createNotificationRecord(
        photo.uploaderId,
        userId,
        'LIKE',
        { likerName, thumbnailUrl: photo.thumbnailUrl, galleryId },
        photoId,
        'photo'
      );
    }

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





