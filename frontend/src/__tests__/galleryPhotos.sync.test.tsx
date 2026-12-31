import React from 'react';
import { act, create } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DatabaseProvider } from '@nozbe/watermelondb/react';
import type { Database } from '@nozbe/watermelondb';

const mockFetchChanges = jest.fn();
const mockLiked = jest.fn();
jest.mock('../services/api/photos.service', () => ({
  fetchPhotoChanges: (...a: any[]) => mockFetchChanges(...a),
  getLikedPhotoIds: (...a: any[]) => mockLiked(...a),
  deletePhoto: jest.fn(),
}));
jest.mock('../services/api/gallery.service', () => ({
  getGalleryDetails: jest.fn().mockRejectedValue(new Error('offline')),
  getRateLimitState: jest.fn().mockResolvedValue(null),
}));
jest.mock('../services/api/safety.service', () => ({ getBlockedUsers: jest.fn().mockResolvedValue([]) }));
const mockSocketHandlers: Record<string, any> = {};
jest.mock('../services/socketClient', () => ({
  socket: { on: (e: string, h: any) => { mockSocketHandlers[e] = h; }, off: jest.fn() },
}));

import { makeTestDatabase } from './testDatabase';
import { syncGalleryPhotos } from '../services/sync/galleryPhotos.sync';
import { syncPhotos } from '../services/sync/photos.sync';
import { syncGalleries, syncCommunityGalleries } from '../services/sync/gallery.sync';
import { createCoalescer } from '../services/sync/coalesce';
import { useGallery } from '../hooks/useGalleryData';
import { useSocketEvents } from '../hooks/useSocketEvents';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const photo = (id: string, extra: any = {}): any => ({
  id, galleryId: 'g', uploaderId: 'u2', s3Key: `k-${id}`, s3Url: `u-${id}`,
  createdAt: '2024-01-01T00:00:00.000Z', photoTags: [], ...extra,
});
const page = (photos: any[], nextCursor: string, extra: any = {}) => ({ photos, deletedIds: [], nextCursor, hasMore: false, ...extra });
const ids = async (db: Database, table = 'photos') => (await db.get<any>(table).query().fetch()).map(r => r.id).sort();
const addGallery = (db: Database, id = 'g', set: (r: any) => void = () => {}) =>
  db.write(() => db.get<any>('galleries').create(r => { r._raw.id = id; r.name = id; set(r); }));
const cursorOf = async (db: Database) => (await db.get<any>('galleries').find('g')).photosSyncCursor;
const deferred = () => { let resolve!: (v?: any) => void; const promise = new Promise<any>(r => { resolve = r; }); return { promise, resolve }; };
const flush = (ms = 20) => act(async () => { await new Promise(r => setTimeout(() => r(undefined), ms)); });

let db: Database;
beforeEach(async () => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  mockFetchChanges.mockReset();
  mockLiked.mockReset().mockResolvedValue([]);
  db = makeTestDatabase();
});

describe('syncGalleryPhotos', () => {
  it('fetches older photos even when the user\'s own newer upload is already synced', async () => {
    await addGallery(db);
    await syncPhotos(db, [photo('mine', { createdAt: '2025-01-01T00:00:00.000Z' })]);
    mockFetchChanges.mockResolvedValue(page([photo('older'), photo('mine')], 'c1'));
    await syncGalleryPhotos(db, 'g');
    expect(mockFetchChanges).toHaveBeenCalledWith('g', undefined);
    expect(await ids(db)).toEqual(['mine', 'older']);
    expect(await cursorOf(db)).toBe('c1');
  });

  it('resumes from the stored cursor, following pages and applying tag changes and deletions', async () => {
    await addGallery(db, 'g', r => { r.photosSyncCursor = 'c1'; });
    await syncPhotos(db, [photo('a'), photo('b', { photoTags: [{ tagId: 't1' }] }), photo('untouched')]);
    mockFetchChanges
      .mockResolvedValueOnce(page([photo('a', { photoTags: [{ tagId: 't2' }] })], 'c2', { hasMore: true }))
      .mockResolvedValueOnce(page([], 'c3', { deletedIds: ['b'] }));
    await syncGalleryPhotos(db, 'g');
    expect(mockFetchChanges.mock.calls.map(c => c[1])).toEqual(['c1', 'c2']);
    expect(await ids(db)).toEqual(['a', 'untouched']);
    const tags = await db.get<any>('photo_tags').query().fetch();
    expect(tags.map(t => [t.photoId, t.tagId])).toEqual([['a', 't2']]); // b's tag went with it
    expect(await cursorOf(db)).toBe('c3');
  });

  it('keeps the last applied cursor when a later page fails', async () => {
    await addGallery(db, 'g', r => { r.photosSyncCursor = 'c1'; });
    mockFetchChanges.mockResolvedValueOnce(page([photo('a')], 'c2', { hasMore: true })).mockRejectedValueOnce(new Error('net'));
    await expect(syncGalleryPhotos(db, 'g')).rejects.toThrow('net');
    expect(await cursorOf(db)).toBe('c2');
  });

  it('does not store a cursor for an interrupted full sync', async () => {
    await addGallery(db);
    mockFetchChanges.mockResolvedValueOnce(page([photo('a')], 'c1', { hasMore: true })).mockRejectedValueOnce(new Error('net'));
    await expect(syncGalleryPhotos(db, 'g')).rejects.toThrow('net');
    expect(await cursorOf(db)).toBeNull();
  });

  it('full sync removes stale photos but keeps an upload confirmed while it ran', async () => {
    await addGallery(db);
    await syncPhotos(db, [photo('stale')]);
    const gate = deferred();
    mockFetchChanges.mockReturnValue(gate.promise);
    const run = syncGalleryPhotos(db, 'g');
    await new Promise(r => setTimeout(() => r(undefined), 10));
    await syncPhotos(db, [photo('justUploaded')]);
    gate.resolve(page([photo('a')], 'c1'));
    await run;
    expect(await ids(db)).toEqual(['a', 'justUploaded']);
  });

  it('starts over when the server rejects the cursor', async () => {
    await addGallery(db, 'g', r => { r.photosSyncCursor = 'bad'; });
    mockFetchChanges
      .mockRejectedValueOnce(Object.assign(new Error('400'), { response: { status: 400 } }))
      .mockResolvedValueOnce(page([photo('a')], 'c1'));
    await syncGalleryPhotos(db, 'g');
    expect(mockFetchChanges.mock.calls.map(c => c[1])).toEqual(['bad', undefined]);
    expect(await cursorOf(db)).toBe('c1');
  });

  it('runs once at a time and merges mid-run requests into one follow-up', async () => {
    await addGallery(db);
    const gate = deferred();
    mockFetchChanges.mockReturnValueOnce(gate.promise).mockResolvedValue(page([photo('a')], 'c2'));
    const runs = [1, 2, 3, 4].map(() => syncGalleryPhotos(db, 'g'));
    await new Promise(r => setTimeout(() => r(undefined), 10));
    expect(mockFetchChanges).toHaveBeenCalledTimes(1);
    gate.resolve(page([photo('a')], 'c1'));
    await Promise.all(runs);
    expect(mockFetchChanges.mock.calls.map(c => c[1])).toEqual([undefined, 'c1']);
    await syncGalleryPhotos(db, 'g');
    expect(mockFetchChanges).toHaveBeenCalledTimes(3);
  });

  it('still runs the follow-up when the current run fails', async () => {
    await addGallery(db);
    mockFetchChanges.mockRejectedValueOnce(new Error('net')).mockResolvedValue(page([photo('a')], 'c1'));
    const first = syncGalleryPhotos(db, 'g');
    const second = syncGalleryPhotos(db, 'g');
    await expect(first).rejects.toThrow('net');
    await second;
    expect(await ids(db)).toEqual(['a']);
  });

  it('writes nothing if the database was reset by a logout while fetching', async () => {
    await addGallery(db);
    const gate = deferred();
    mockFetchChanges.mockReturnValue(gate.promise);
    const run = syncGalleryPhotos(db, 'g');
    await new Promise(r => setTimeout(() => r(undefined), 10));
    await db.write(() => db.unsafeResetDatabase());
    gate.resolve(page([photo('previousAccount')], 'c1'));
    await expect(run).rejects.toThrow('reset');
    expect(await ids(db)).toEqual([]);
  });
});

describe('syncPhotos', () => {
  it('survives concurrent runs and duplicate ids', async () => {
    await Promise.all([syncPhotos(db, [photo('a')]), syncPhotos(db, [photo('a'), photo('b'), photo('b')])]);
    expect(await ids(db)).toEqual(['a', 'b']);
  });

  it.each(['upload_failed', 'failed_permanent'])('does not duplicate a %s upload the server already has', async status => {
    await db.write(() => db.get<any>('photos').create(r => {
      r._raw.id = 'temp'; r.galleryId = 'g'; r.uploaderId = 'u2'; r.s3Key = 'k-a'; r.status = status;
    }));
    await syncPhotos(db, [photo('a')]);
    expect(await ids(db)).toEqual(['temp']);
  });
});

describe('gallery sync', () => {
  const remote: any = {
    id: 'g', name: 'Trip ', type: 'EVENT', ownerId: 'o', iconUrl: null, addPermission: 'ADMIN', deletePermission: 'ADMIN',
    editPermission: 'ADMIN', defaultTagId: null, communityId: 'c', communityName: 'C', photoCount: 2, memberCount: 1,
    lastPhotoAt: '2024-01-02T00:00:00.000Z', startDate: '2024-01-01T00:00:00.000Z', endDate: null, location: null,
    shareableLink: null, lastUploadedByName: null, createdAt: '2024-01-01T00:00:00.000Z', updatedAt: '2024-01-01T00:00:00.000Z',
  };
  it.each([
    ['syncGalleries', (r: any) => syncGalleries(db, [r])],
    ['syncCommunityGalleries', (r: any) => syncCommunityGalleries(db, [r], 'c')],
  ])('%s writes only when something changed', async (_name, sync) => {
    await sync(remote);
    const batch = jest.spyOn(db, 'batch');
    await sync(remote);
    expect(batch).not.toHaveBeenCalled();
    await sync({ ...remote, lastPhotoAt: '2024-01-03T00:00:00.000Z' });
    expect(batch).toHaveBeenCalledTimes(1);
  });
});

describe('createCoalescer', () => {
  it('turns a burst into one immediate and one trailing call per key', () => {
    jest.useFakeTimers();
    try {
      const run = jest.fn();
      const c = createCoalescer(run, 2000);
      for (let i = 0; i < 50; i++) c.request('g');
      c.request('other');
      expect(run.mock.calls).toEqual([['g'], ['other']]);
      jest.advanceTimersByTime(2000);
      expect(run.mock.calls).toEqual([['g'], ['other'], ['g']]);
      jest.advanceTimersByTime(10000);
      expect(run).toHaveBeenCalledTimes(3);
      c.request('g'); c.request('g'); c.cancel();
      jest.advanceTimersByTime(10000);
      expect(run).toHaveBeenCalledTimes(4);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('hooks', () => {
  const client = () => new QueryClient({ defaultOptions: { queries: { gcTime: 0 } } });
  const render = async (Probe: () => null, queryClient = client()) => {
    let root: any;
    await act(async () => {
      root = create(<DatabaseProvider database={db}><QueryClientProvider client={queryClient}><Probe /></QueryClientProvider></DatabaseProvider>);
    });
    return root;
  };

  it('useGallery waits for a gallery that is not stored yet and picks it up on arrival', async () => {
    mockFetchChanges.mockResolvedValue(page([], 'c1'));
    let latest: any;
    const root = await render(() => { latest = useGallery('g'); return null; });
    await flush();
    expect(latest.gallery).toBeNull();
    await act(async () => { await addGallery(db); });
    await flush();
    expect(latest.gallery?.id).toBe('g');
    await act(async () => { root.unmount(); });
  });

  it('photo_deleted removes the photo and its tags, and a burst of new_photo causes one sync request', async () => {
    await syncPhotos(db, [photo('a', { photoTags: [{ tagId: 't' }] })]);
    const queryClient = client();
    const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
    const root = await render(() => { useSocketEvents(); return null; }, queryClient);
    await act(async () => { await mockSocketHandlers.photo_deleted({ photoId: 'a', galleryId: 'g' }); });
    expect(await ids(db)).toEqual([]);
    expect(await ids(db, 'photo_tags')).toEqual([]);
    for (let i = 0; i < 20; i++) mockSocketHandlers.new_photo({ id: `${i}`, galleryId: 'g2', uploaderId: 'u' });
    expect(invalidate).toHaveBeenCalledTimes(2); // one for g, one for g2
    await act(async () => { root.unmount(); });
  });
});
