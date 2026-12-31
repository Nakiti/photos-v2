import { PrismaClient } from '@prisma/client';
import { DeleteObjectsCommand } from '@aws-sdk/client-s3';
import config from '../../../../config/config.js';
import { s3Client } from '../../../../libs/s3.js';

const prisma = new PrismaClient();

/**
 * Permanently deletes the stored files of a soft-deleted photo.
 * Only touches keys inside the photo's own gallery that no live photo still uses.
 */
export async function deletePhotoFiles(galleryId: string, keys: string[]): Promise<string[]> {
  const ownKeys = keys.filter(
    key => key.startsWith(`photos/${galleryId}/`) || key.startsWith(`thumbnails/${galleryId}/`),
  );
  return deleteStoredFiles(ownKeys);
}

/**
 * Permanently deletes stored files, except any that a live photo still uses.
 * Takes at most 1000 keys (the S3 limit); callers must have checked who owns them.
 * Throws when S3 reports a failure so the queue retries the job.
 */
export async function deleteStoredFiles(keys: string[]): Promise<string[]> {
  if (keys.length === 0) return [];

  const stillUsed = await prisma.photo.findMany({
    where: {
      deletedAt: null,
      OR: [{ s3Key: { in: keys } }, { thumbnailKey: { in: keys } }],
    },
    select: { s3Key: true, thumbnailKey: true },
  });
  const usedKeys = new Set(stillUsed.flatMap(p => [p.s3Key, p.thumbnailKey]));
  const deletable = keys.filter(key => !usedKeys.has(key));
  if (deletable.length === 0) return [];

  const result = await s3Client.send(new DeleteObjectsCommand({
    Bucket: config.aws.s3Bucket!,
    Delete: { Objects: deletable.map(Key => ({ Key })) },
  }));
  // DeleteObjects resolves even when individual keys fail.
  if (result.Errors && result.Errors.length > 0) {
    throw new Error(`S3 failed to delete ${result.Errors.length} file(s): ${result.Errors[0]?.Code ?? 'unknown'}`);
  }
  return deletable;
}
