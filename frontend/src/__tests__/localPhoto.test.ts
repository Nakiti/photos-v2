import RNFS from 'react-native-fs';
import { makeTestDatabase } from './testDatabase';
import { discardUnsyncedPhoto, PhotoUploadingError } from '../services/localPhoto.service';

const setup = async (status: string) => {
  const db = makeTestDatabase();
  await db.write(async () => {
    await db.batch(
      db.get<any>('photos').prepareCreate(r => {
        r._raw.id = 'p1'; r.galleryId = 'g1'; r.uploaderId = 'u1'; r.status = status;
        r.localUri = 'file:///docs/p1.jpg'; r.localThumbnailUri = 'file:///cache/t1.jpg';
      }),
      db.get<any>('photo_tags').prepareCreate(r => { r.photoId = 'p1'; r.tagId = 't1'; }),
      db.get<any>('photo_attempts').prepareCreate(r => { r.photoId = 'p1'; r.galleryId = 'g1'; r.userId = 'u1'; r.attemptedAt = 1; r.status = 'pending'; }),
    );
  });
  const counts = () => Promise.all(['photos', 'photo_tags', 'photo_attempts'].map(t => db.get(t).query().fetchCount()));
  return { db, counts };
};

beforeEach(() => jest.clearAllMocks());

describe('discardUnsyncedPhoto', () => {
  it.each(['queued', 'sync_pending', 'upload_failed', 'failed_permanent'])('removes a %s photo, its rows and files', async status => {
    const { db, counts } = await setup(status);
    expect(await discardUnsyncedPhoto(db, 'p1')).toBe(true);
    expect(await counts()).toEqual([0, 0, 0]);
    expect(RNFS.unlink).toHaveBeenCalledWith('/docs/p1.jpg');
    expect(RNFS.unlink).toHaveBeenCalledWith('/cache/t1.jpg');
  });

  it('leaves synced photos for the server to delete', async () => {
    const { db, counts } = await setup('synced');
    expect(await discardUnsyncedPhoto(db, 'p1')).toBe(false);
    expect(await counts()).toEqual([1, 1, 1]);
    expect(RNFS.unlink).not.toHaveBeenCalled();
  });

  it('refuses while the upload is in flight', async () => {
    const { db, counts } = await setup('uploading');
    await expect(discardUnsyncedPhoto(db, 'p1')).rejects.toBeInstanceOf(PhotoUploadingError);
    expect(await counts()).toEqual([1, 1, 1]);
  });

  it('returns false for a photo that is not stored locally', async () => {
    const { db } = await setup('queued');
    expect(await discardUnsyncedPhoto(db, 'missing')).toBe(false);
  });

  it.each([['photos/g1/k.jpg', null], [undefined, 'c1']])('with s3Key %s leaves the sync cursor as %s', async (s3Key, expected) => {
    const { db } = await setup('upload_failed');
    await db.write(async () => {
      await db.get<any>('galleries').create(r => { r._raw.id = 'g1'; r.photosSyncCursor = 'c1'; });
      const photo = await db.get<any>('photos').find('p1');
      await photo.update((r: any) => { r.s3Key = s3Key; });
    });
    await discardUnsyncedPhoto(db, 'p1');
    expect((await db.get<any>('galleries').find('g1')).photosSyncCursor).toBe(expected);
  });
});
