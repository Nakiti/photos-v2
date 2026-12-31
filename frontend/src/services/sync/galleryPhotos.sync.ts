import { Database, Q } from '@nozbe/watermelondb';
import Gallery from '../../db/models/Gallery';
import { fetchPhotoChanges, getLikedPhotoIds } from '../api/photos.service';
import {
  getSyncedPhotoIds,
  reconcileDeletedPhotos,
  reconcileDeletedPhotosSince,
  syncLikedStatus,
  syncPhotos,
} from './photos.sync';

const findGallery = async (database: Database, galleryId: string): Promise<Gallery | undefined> => {
  const [gallery] = await database.collections
    .get<Gallery>('galleries')
    .query(Q.where('id', galleryId))
    .fetch();
  return gallery;
};

// If the gallery isn't stored yet the cursor is dropped and the next sync is a full one.
const saveCursor = (database: Database, galleryId: string, cursor: string | null) =>
  database.write(async () => {
    const gallery = await findGallery(database, galleryId);
    if (!gallery || gallery.photosSyncCursor === cursor) return;
    await database.batch(gallery.prepareUpdate(g => { g.photosSyncCursor = cursor; }));
  });

const runSync = async (database: Database, galleryId: string): Promise<void> => {
  // Logout resets the database. Never write one account's response into the next one's data.
  const resetCount = database._resetCount;
  const assertSameSession = () => {
    if (database._resetCount !== resetCount) throw new Error('Photo sync aborted: database was reset');
  };

  const startCursor = (await findGallery(database, galleryId))?.photosSyncCursor || undefined;
  const isFullSync = !startCursor;
  // Taken before the first request, so uploads confirmed while we page are never removed.
  const candidateIds = isFullSync ? await getSyncedPhotoIds(database, galleryId) : [];
  const seenIds: string[] = [];

  let cursor = startCursor;
  let hasMore = true;
  while (hasMore) {
    let page;
    try {
      page = await fetchPhotoChanges(galleryId, cursor);
    } catch (error: any) {
      if (startCursor && error?.response?.status === 400) {
        // The server no longer accepts this cursor: start over.
        assertSameSession();
        await saveCursor(database, galleryId, null);
        return runSync(database, galleryId);
      }
      throw error;
    }

    assertSameSession();
    await syncPhotos(database, page.photos);
    await reconcileDeletedPhotosSince(database, galleryId, page.deletedIds);
    seenIds.push(...page.photos.map(p => p.id));
    cursor = page.nextCursor;
    hasMore = page.hasMore;

    // An interrupted full sync has to restart, or it would never remove stale photos.
    if (!isFullSync) await saveCursor(database, galleryId, cursor);
  }

  if (isFullSync) {
    await reconcileDeletedPhotos(database, galleryId, seenIds, candidateIds);
    await saveCursor(database, galleryId, cursor!);
  }

  const likedIds = await getLikedPhotoIds(galleryId);
  assertSameSession();
  await syncLikedStatus(database, galleryId, likedIds);
};

type SyncState = { current: Promise<void>; followUp: Promise<void> | null };
const syncStates = new WeakMap<Database, Map<string, SyncState>>();

/**
 * Syncs a gallery's photos from the server, one run at a time per gallery.
 * The running sync may already have read past a change, so calls made during a run
 * share a single follow-up run.
 */
export const syncGalleryPhotos = (database: Database, galleryId: string): Promise<void> => {
  let states = syncStates.get(database);
  if (!states) {
    states = new Map();
    syncStates.set(database, states);
  }
  const byGallery = states;

  const start = (): Promise<void> => {
    const state: SyncState = { current: runSync(database, galleryId), followUp: null };
    byGallery.set(galleryId, state);
    const cleanUp = () => {
      if (byGallery.get(galleryId) === state && !state.followUp) byGallery.delete(galleryId);
    };
    state.current.then(cleanUp, cleanUp);
    return state.current;
  };

  const running = byGallery.get(galleryId);
  if (!running) return start();
  if (!running.followUp) running.followUp = running.current.then(start, start);
  return running.followUp;
};
