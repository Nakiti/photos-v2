import { photoQueue } from './queue.js';
import { createLogger } from './logger.js';

const log = createLogger('storedFiles');

// S3 deletes at most 1000 objects per request; one job is one request.
const KEYS_PER_JOB = 500;

/** The S3 keys of the given photos, limited to keys inside each photo's own gallery. */
export function photoFileKeys(
  photos: { galleryId: string; s3Key: string; thumbnailKey: string | null }[],
): string[] {
  return photos.flatMap(({ galleryId, s3Key, thumbnailKey }) =>
    [s3Key, thumbnailKey].filter((key): key is string =>
      !!key && (key.startsWith(`photos/${galleryId}/`) || key.startsWith(`thumbnails/${galleryId}/`)),
    ),
  );
}

/**
 * The S3 key behind a stored icon or avatar URL, as a list to spread. Clients can
 * set these URLs to anything, so a key outside `ownPrefix` is ignored: it may
 * belong to someone else.
 */
export function ownedImageKey(url: string | null | undefined, ownPrefix: string): string[] {
  if (!url) return [];
  try {
    const key = new URL(url).pathname.slice(1);
    return key.startsWith(ownPrefix) ? [key] : [];
  } catch {
    return [];
  }
}

/**
 * Removes files in the background, with retries. Call it after the rows that used
 * them are committed as deleted. Never throws: the data is already gone for users,
 * so a queue outage must not fail the request.
 */
export function queueStoredFileDeletion(keys: string[]): void {
  const uniqueKeys = Array.from(new Set(keys));
  if (uniqueKeys.length === 0) return;

  const jobs = [];
  for (let i = 0; i < uniqueKeys.length; i += KEYS_PER_JOB) {
    jobs.push({
      name: 'delete-stored-files',
      data: { keys: uniqueKeys.slice(i, i + KEYS_PER_JOB) },
      opts: { attempts: 8, backoff: { type: 'exponential', delay: 30_000 }, removeOnComplete: true },
    });
  }
  // The rows are gone, so the keys in this log line are the only record of the files.
  photoQueue.addBulk(jobs).catch(err => log.error({ err, keys: uniqueKeys }, 'failed to queue stored file deletion'));
}
