import { QueryClient } from '@tanstack/react-query';
import { makeTestDatabase } from './testDatabase';
import { claimLocalData, recordLocalDataOwner, wipeLocalData } from '../services/localData';

const seedPhoto = (db: any, uploaderId: string) =>
  db.write(() =>
    db.get('photos').create((r: any) => {
      r.galleryId = 'g';
      r.uploaderId = uploaderId;
      r.status = 'queued';
    }),
  );
const photoCount = (db: any) => db.get('photos').query().fetchCount();

const setup = () => {
  const queryClient = new QueryClient();
  queryClient.setQueryData(['cached'], 'private');
  return { db: makeTestDatabase(), queryClient };
};

describe('claimLocalData', () => {
  it('keeps unsent photos when the same user signs back in', async () => {
    const { db, queryClient } = setup();
    await claimLocalData(db, queryClient, 'u1');
    await seedPhoto(db, 'u1');
    await claimLocalData(db, queryClient, 'u1');
    expect(await photoCount(db)).toBe(1);
  });

  it('wipes rows and cached queries when a different user signs in', async () => {
    const { db, queryClient } = setup();
    await claimLocalData(db, queryClient, 'u1');
    await seedPhoto(db, 'u1');
    await claimLocalData(db, queryClient, 'u2');
    expect(await photoCount(db)).toBe(0);
    expect(queryClient.getQueryData(['cached'])).toBeUndefined();

    // The data now belongs to u2
    await seedPhoto(db, 'u2');
    await claimLocalData(db, queryClient, 'u2');
    expect(await photoCount(db)).toBe(1);
  });

  it('wipes existing rows when nobody is recorded as the owner', async () => {
    const { db, queryClient } = setup();
    await seedPhoto(db, 'u1');
    await claimLocalData(db, queryClient, 'u1');
    expect(await photoCount(db)).toBe(0);
  });

  it('fails instead of continuing when the wipe fails', async () => {
    const { db, queryClient } = setup();
    await claimLocalData(db, queryClient, 'u1');
    jest.spyOn(db, 'unsafeResetDatabase').mockRejectedValue(new Error('disk'));
    await expect(claimLocalData(db, queryClient, 'u2')).rejects.toThrow('disk');
  });
});

it('recordLocalDataOwner protects an already signed-in install and never overwrites', async () => {
  const { db, queryClient } = setup();
  await seedPhoto(db, 'u1');
  await recordLocalDataOwner(db, 'u1');
  await recordLocalDataOwner(db, 'u2');
  await claimLocalData(db, queryClient, 'u1');
  expect(await photoCount(db)).toBe(1);
});

it('wipeLocalData tells live queries that the photos are gone', async () => {
  const { db, queryClient } = setup();
  await seedPhoto(db, 'u1');
  let latest: any[] = [];
  const sub = db.get('photos').query().observe().subscribe(rows => { latest = rows; });
  await new Promise(r => setTimeout(r, 10));
  expect(latest).toHaveLength(1);
  await wipeLocalData(db, queryClient);
  expect(latest).toHaveLength(0);
  sub.unsubscribe();
});
