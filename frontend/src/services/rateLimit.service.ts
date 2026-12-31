import { Database, Q } from '@nozbe/watermelondb';
import PhotoAttempt from '../db/models/PhotoAttempt';

export const UPLOAD_WINDOW_MS = 60 * 60 * 1000; // 1 hour
export const DEFAULT_UPLOAD_LIMIT = 200; // matches the server default

const attemptsOf = (database: Database) =>
  database.collections.get<PhotoAttempt>('photo_attempts');

/**
 * Times (oldest first) of this user's completed uploads to a gallery within the
 * window. Waiting photos are not included: they haven't used any of the limit.
 */
export async function getConfirmedUploadTimes(
  database: Database,
  galleryId: string,
  userId: string,
): Promise<number[]> {
  const attempts = await attemptsOf(database)
    .query(
      Q.where('gallery_id', galleryId),
      Q.where('user_id', userId),
      Q.where('status', 'confirmed'),
      Q.where('attempted_at', Q.gt(Date.now() - UPLOAD_WINDOW_MS)),
    )
    .fetch();
  return attempts.map(attempt => attempt.attemptedAt).sort((a, b) => a - b);
}

/** Prepares a pending attempt, to be saved in the same batch as its photo. */
export function prepareLocalAttempt(
  database: Database,
  galleryId: string,
  userId: string,
  photoId: string,
): PhotoAttempt {
  return attemptsOf(database).prepareCreate(record => {
    record.galleryId = galleryId;
    record.userId = userId;
    record.attemptedAt = Date.now();
    record.status = 'pending';
    record.photoId = photoId;
  });
}

const findAttemptByPhotoId = async (database: Database, photoId: string) => {
  const attempts = await attemptsOf(database).query(Q.where('photo_id', photoId)).fetch();
  return attempts[0] ?? null;
};

/**
 * Counts a finished upload against the limit, timed from now because that is
 * when the server counts it. Creates the attempt if it was already cleaned up.
 */
export async function confirmAttemptForPhoto(
  database: Database,
  galleryId: string,
  userId: string,
  photoId: string,
): Promise<void> {
  await database.write(async () => {
    const existing = await findAttemptByPhotoId(database, photoId);
    const confirm = (record: PhotoAttempt) => {
      record.galleryId = galleryId;
      record.userId = userId;
      record.photoId = photoId;
      record.status = 'confirmed';
      record.attemptedAt = Date.now();
    };
    await database.batch(
      existing ? existing.prepareUpdate(confirm) : attemptsOf(database).prepareCreate(confirm),
    );
  });
}

/** Marks a photo's attempt as refused by the server's upload limit. */
export async function rejectAttemptForPhoto(
  database: Database,
  photoId: string,
  retryAfter: number,
): Promise<void> {
  await database.write(async () => {
    const attempt = await findAttemptByPhotoId(database, photoId);
    if (!attempt) return;
    await database.batch(
      attempt.prepareUpdate(record => {
        record.status = 'rejected';
        record.serverRejected = true;
        record.retryAfter = retryAfter;
      }),
    );
  });
}

/** Deletes attempts that have left the window and no longer affect the limit. */
export async function cleanupOldAttempts(database: Database): Promise<void> {
  await database.write(async () => {
    const oldAttempts = await attemptsOf(database)
      .query(Q.where('attempted_at', Q.lte(Date.now() - UPLOAD_WINDOW_MS)))
      .fetch();
    if (oldAttempts.length > 0) {
      await database.batch(...oldAttempts.map(attempt => attempt.prepareDestroyPermanently()));
    }
  });
}
