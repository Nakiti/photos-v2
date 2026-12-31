import { Worker } from 'bullmq';
import * as Sentry from '@sentry/node';
import { PrismaClient } from '@prisma/client';
import { redisConnection, redis } from '../../libs/redis.js';
import { sendPushNotifications, createNotificationRecord, takeBufferedUploads } from '../api/notifications/notifications.service.js';
import { deletePhotoFiles, deleteStoredFiles } from '../api/galleries/photos/photoFiles.service.js';
import { getBlockedUserIds, getBlockedUserIdsFor } from '../api/users/blocks/blocks.service.js';
import { createLogger } from '../../libs/logger.js';

const log = createLogger('worker');

const prisma = new PrismaClient();
const MEMBER_BATCH_SIZE = 100;

type MemberWithDevices = {
  id: string;
  userId: string;
  user: { devices: { token: string }[] };
};

type MemberMessage = {
  body: string;
  actorId: string;
  notificationData: Record<string, unknown>;
};

/**
 * Iterates gallery members in batches, filtering out muted and excluded users,
 * creates notification records, and sends push notifications — all without loading
 * the full member list into memory at once.
 *
 * `messageFor` builds each member's message; returning null skips that member.
 */
async function notifyGalleryMembers(
  galleryId: string,
  excludeUserIds: Set<string>,
  title: string,
  pushData: Record<string, unknown>,
  messageFor: (userId: string) => MemberMessage | null,
) {
  let cursor: string | undefined;

  while (true) {
    const batch = (await prisma.membership.findMany({
      where: {
        galleryId,
        userId: { notIn: Array.from(excludeUserIds) },
        isMuted: false,
      },
      select: {
        id: true,
        userId: true,
        user: { select: { devices: { select: { token: true } } } },
      },
      take: MEMBER_BATCH_SIZE,
      orderBy: { id: 'asc' },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    } as any)) as unknown as MemberWithDevices[];

    if (batch.length === 0) break;

    const recipients = batch.flatMap(member => {
      const message = messageFor(member.userId);
      return message ? [{ member, message }] : [];
    });

    // Create in-app notification records for all recipients regardless of push token availability
    await Promise.allSettled(
      recipients.map(({ member, message }) =>
        createNotificationRecord(
          member.userId,
          message.actorId,
          'SYSTEM',
          message.notificationData,
          galleryId,
          'Gallery',
        )
      )
    );

    // Recipients can have different text, so send one multicast per distinct body.
    const tokensByBody = new Map<string, string[]>();
    for (const { member, message } of recipients) {
      const tokens = tokensByBody.get(message.body) ?? [];
      tokens.push(...member.user.devices.map(d => d.token));
      tokensByBody.set(message.body, tokens);
    }

    for (const [body, tokens] of tokensByBody) {
      if (tokens.length === 0) continue;
      const deadTokens = await sendPushNotifications(tokens, title, body, pushData);
      if (deadTokens.length > 0) {
        log.warn({ count: deadTokens.length }, 'removing invalid device tokens');
        await prisma.device.deleteMany({ where: { token: { in: deadTokens } } });
      }
    }

    if (batch.length < MEMBER_BATCH_SIZE) break;
    cursor = batch[batch.length - 1]!.id;
  }
}

export const worker = new Worker('photo-notifications', async (job) => {
  log.info({ jobId: job.id, jobName: job.name }, 'processing job');

  if (job.name === 'check-buffer') {
    const { galleryId, galleryName } = job.data;
    const counts = await takeBufferedUploads(galleryId, String(job.id));
    const total = Array.from(counts.values()).reduce((sum, n) => sum + n, 0);

    if (total > 0) {
      const activeUserIds = await redis.hkeys(`gallery:${galleryId}:users`);
      const blockedByUploader = await getBlockedUserIdsFor(Array.from(counts.keys()));

      await notifyGalleryMembers(
        galleryId,
        new Set(activeUserIds),
        galleryName || 'New Photos',
        { galleryId },
        (userId) => {
          // Members are only told about photos other people added, and not
          // about anyone they blocked or were blocked by.
          let count = total - (counts.get(userId) ?? 0);
          for (const [uploaderId, blockedIds] of blockedByUploader) {
            if (blockedIds.has(userId)) count -= counts.get(uploaderId) ?? 0;
          }
          if (count <= 0) return null;
          const photoText = `${count} new photo${count === 1 ? '' : 's'}`;
          return {
            body: `${photoText} ${count === 1 ? 'was' : 'were'} added to ${galleryName || 'the gallery'}`,
            actorId: userId,
            notificationData: { galleryName: galleryName || 'the gallery', previewText: photoText },
          };
        },
      );
    }
    return;
  }

  if (job.name === 'delete-photo-files') {
    const { photoId, galleryId, keys } = job.data;
    const deleted = await deletePhotoFiles(galleryId, keys);
    log.info({ photoId, galleryId, count: deleted.length }, 'deleted photo files');
    return;
  }

  // Files of a deleted gallery, group or account
  if (job.name === 'delete-stored-files') {
    const deleted = await deleteStoredFiles(job.data.keys);
    log.info({ count: deleted.length }, 'deleted stored files');
    return;
  }

  if (job.name === 'cleanup-old-notifications') {
    const cutoff = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000); // 90 days
    const { count } = await prisma.notification.deleteMany({
      where: { isRead: true, createdAt: { lt: cutoff } },
    });
    log.info({ count }, 'cleanup: deleted old read notifications');
    return;
  }

  if (job.name === 'reconcile-counts') {
    const [galleryResult, communityResult] = await Promise.all([
      prisma.$executeRaw`
        UPDATE Gallery g
        SET
          g.memberCount = (SELECT COUNT(*) FROM Membership m WHERE m.galleryId = g.id),
          g.photoCount  = (SELECT COUNT(*) FROM Photo p WHERE p.galleryId = g.id AND p.deletedAt IS NULL)
      `,
      prisma.$executeRaw`
        UPDATE Community c
        SET
          c.memberCount  = (SELECT COUNT(*) FROM CommunityMembership cm WHERE cm.communityId = c.id),
          c.galleryCount = (SELECT COUNT(*) FROM Gallery ga WHERE ga.communityId = c.id)
      `,
    ]);
    log.info({ galleryRows: galleryResult, communityRows: communityResult }, 'reconcile: updated counts');
    return;
  }

  // 'process-new-photo' — immediate notification for the first upload in a window
  const { galleryId, photo } = job.data;
  const { uploaderId, uploaderName, galleryName, id: photoId } = photo;

  const roomKey = `gallery:${galleryId}:users`;
  const activeUserIds = await redis.hkeys(roomKey);
  const excludeIds = new Set(activeUserIds);
  // Jobs queued before uploaderId was added to the payload don't carry it.
  if (uploaderId) {
    excludeIds.add(uploaderId);
    for (const id of await getBlockedUserIds(uploaderId)) excludeIds.add(id);
  }

  const notificationData = {
    galleryName: galleryName || 'the gallery',
    previewText: `${uploaderName} added a photo`,
  };

  await notifyGalleryMembers(
    galleryId,
    excludeIds,
    galleryName || 'New Photo',
    { galleryId, photoId },
    (userId) => ({
      body: `${uploaderName} added a photo to ${galleryName || 'the gallery'}`,
      actorId: uploaderId ?? userId,
      notificationData,
    }),
  );
}, {
  connection: redisConnection,
});

// Surface job failures: log via pino and report to Sentry (no-op when disabled).
worker.on('failed', (job, err) => {
  log.error({ err, jobId: job?.id, jobName: job?.name }, 'worker job failed');
  Sentry.captureException(err, { extra: { jobId: job?.id, jobName: job?.name } });
});

