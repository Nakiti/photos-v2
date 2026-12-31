import { Database } from '@nozbe/watermelondb';
import type { QueryClient } from '@tanstack/react-query';
import { clearBlockList } from './blockList.service';

// Which user the rows in the local database belong to. Stored in WatermelonDB's
// own local storage so it survives a forced logout and is wiped with the data.
const OWNER_KEY = 'data_owner_user_id';
const DATA_TABLES = ['users', 'galleries', 'photos'];

/** Erases every local row and all cached server data. */
export async function wipeLocalData(database: Database, queryClient: QueryClient): Promise<void> {
  queryClient.clear();
  await clearBlockList();
  await database.write(async () => {
    // Delete photos as ordinary records first: live queries (the upload queue)
    // are told about these deletions, but not about a database reset.
    const photos = await database.get('photos').query().fetch();
    await database.batch(photos.map(photo => photo.prepareDestroyPermanently()));
    // Must run inside a writer; WatermelonDB throws otherwise.
    await database.unsafeResetDatabase();
  });
}

/**
 * Call on login, before the new user's credentials are used. Keeps local data
 * (including unsent photos) when the same user returns; wipes it otherwise.
 * Throws if the wipe fails, so the login fails instead of exposing the data.
 */
export async function claimLocalData(
  database: Database,
  queryClient: QueryClient,
  userId: string,
): Promise<void> {
  const owner = await database.localStorage.get(OWNER_KEY);
  if (owner === userId) return;

  if (owner !== undefined || (await hasLocalData(database))) {
    await wipeLocalData(database, queryClient);
  }
  await database.localStorage.set(OWNER_KEY, userId);
}

/** Records the owner for installs that were already signed in before it was tracked. */
export async function recordLocalDataOwner(database: Database, userId: string): Promise<void> {
  if ((await database.localStorage.get(OWNER_KEY)) === undefined) {
    await database.localStorage.set(OWNER_KEY, userId);
  }
}

async function hasLocalData(database: Database): Promise<boolean> {
  const counts = await Promise.all(DATA_TABLES.map(t => database.get(t).query().fetchCount()));
  return counts.some(count => count > 0);
}
