import { Database, Q } from '@nozbe/watermelondb';
import RNFS from 'react-native-fs';
import Gallery from '../db/models/Gallery';
import Photo from '../db/models/Photo';
import PhotoTag from '../db/models/PhotoTag';
import PhotoAttempt from '../db/models/PhotoAttempt';

export class PhotoUploadingError extends Error {
  constructor() {
    super('Photo is still uploading');
    this.name = 'PhotoUploadingError';
  }
}

const unlinkQuietly = (uri?: string) => {
  if (uri) RNFS.unlink(uri.replace(/^file:\/\//, '')).catch(() => {});
};

/**
 * Removes a photo that only exists on this device (queued, failed or rate-limited).
 * Returns false when the photo is synced or unknown, so the server must delete it.
 * Throws PhotoUploadingError while an upload is in flight: the server may already
 * be creating the photo, so removing the local row would let it reappear.
 */
export const discardUnsyncedPhoto = async (database: Database, photoId: string): Promise<boolean> => {
  const files = await database.write(async () => {
    const [photo] = await database.collections
      .get<Photo>('photos')
      .query(Q.where('id', photoId))
      .fetch();
    if (!photo || photo.status === 'synced') return null;
    if (photo.status === 'uploading') throw new PhotoUploadingError();

    const tags = await database.collections
      .get<PhotoTag>('photo_tags').query(Q.where('photo_id', photoId)).fetch();
    // The upload never happened, so it must not count towards the hourly limit.
    const attempts = await database.collections
      .get<PhotoAttempt>('photo_attempts').query(Q.where('photo_id', photoId)).fetch();

    // An upload that got as far as an S3 key may have been saved by the server even
    // though it failed here, and sync skipped it because of this row. Drop the
    // cursor so the next sync is a full one and shows the photo if it exists.
    const galleries = photo.s3Key
      ? await database.collections
          .get<Gallery>('galleries').query(Q.where('id', photo.galleryId)).fetch()
      : [];

    const uris = [photo.localUri, photo.localThumbnailUri];
    await database.batch(
      ...tags.map(t => t.prepareDestroyPermanently()),
      ...attempts.map(a => a.prepareDestroyPermanently()),
      ...galleries.map(g => g.prepareUpdate(r => { r.photosSyncCursor = null; })),
      photo.prepareDestroyPermanently(),
    );
    return uris;
  });

  if (!files) return false;
  new Set(files).forEach(unlinkQuietly);
  return true;
};
