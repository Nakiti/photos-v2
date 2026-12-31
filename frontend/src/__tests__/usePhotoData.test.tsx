import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DatabaseProvider } from '@nozbe/watermelondb/react';
import ImageResizer from 'react-native-image-resizer';
import RNFS from 'react-native-fs';
import { makeTestDatabase } from './testDatabase';
import { uploadPhotoFlow } from '../services/api/photos.service';
import { useAuthStore } from '../stores/auth.store';
import { useCreateOptimisticPhoto, useCreateOptimisticPhotos, usePhotoUploadQueue } from '../hooks/usePhotoData';
import { useUploadRateLimit } from '../hooks/useUploadRateLimit';

jest.mock('../hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }));
jest.mock('../services/api/photos.service', () => ({ uploadPhotoFlow: jest.fn() }));
jest.mock('uuid', () => { let n = 0; return { v4: () => `id-${++n}` }; });

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const copyFile = RNFS.copyFile as jest.Mock;
let renderer: ReactTestRenderer;

const sleep = (ms: number) => new Promise<void>(r => setTimeout(() => r(), ms));

const renderHook = async <T,>(db: any, hook: () => T) => {
  const result = {} as { current: T };
  const Probe = () => { result.current = hook(); return null; };
  await act(async () => {
    renderer = create(
      <DatabaseProvider database={db}>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { gcTime: 0 } } })}>
          <Probe />
        </QueryClientProvider>
      </DatabaseProvider>,
    );
  });
  return result;
};

beforeEach(() => {
  ['log', 'warn', 'error'].forEach(m => jest.spyOn(console, m as any).mockImplementation(() => {}));
  copyFile.mockReset().mockResolvedValue(undefined);
  (RNFS.unlink as jest.Mock).mockReset().mockResolvedValue(undefined);
});
afterEach(async () => {
  await act(async () => { renderer.unmount(); });
  useAuthStore.getState().logout();
});

describe('useCreateOptimisticPhotos', () => {
  it('queues the readable photos and reports the rest, a few at a time', async () => {
    const db = makeTestDatabase();
    let active = 0; let peak = 0;
    copyFile.mockImplementation(async (source: string) => {
      peak = Math.max(peak, ++active);
      await sleep(1);
      active--;
      if (source.includes('bad')) throw new Error('unreadable');
    });
    const hook = await renderHook(db, useCreateOptimisticPhotos);
    const localUris = [...Array.from({ length: 9 }, (_, i) => `file:///pick/${i}.jpg`), 'file:///pick/bad.jpg'];
    let result: any;
    await act(async () => { result = await hook.current.mutateAsync({ galleryId: 'g', localUris, tagIds: ['t'] }); });

    expect(result).toEqual({ count: 9, failed: 1 });
    expect(peak).toBeLessThanOrEqual(3);
    expect(await db.get('photos').query().fetchCount()).toBe(9);
    expect(await db.get('photo_tags').query().fetchCount()).toBe(9);
    expect(await db.get('photo_attempts').query().fetchCount()).toBe(9);
    expect(RNFS.unlink).toHaveBeenCalledTimes(1);
  });

  it('rejects when no photo could be read', async () => {
    const db = makeTestDatabase();
    copyFile.mockRejectedValue(new Error('unreadable'));
    const hook = await renderHook(db, useCreateOptimisticPhotos);
    await act(async () => {
      await expect(hook.current.mutateAsync({ galleryId: 'g', localUris: ['a', 'b'], tagIds: [] })).rejects.toThrow('unreadable');
    });
    expect(await db.get('photos').query().fetchCount()).toBe(0);
  });
});

it('useCreateOptimisticPhoto queues one photo and cleans up if the thumbnail fails', async () => {
  const db = makeTestDatabase();
  const hook = await renderHook(db, useCreateOptimisticPhoto);
  await act(async () => { await hook.current.mutateAsync({ galleryId: 'g', localUri: 'file:///a.jpg', tagIds: [] }); });
  expect(await db.get('photos').query().fetchCount()).toBe(1);

  (ImageResizer.createResizedImage as jest.Mock).mockRejectedValueOnce(new Error('corrupt'));
  await act(async () => {
    await expect(hook.current.mutateAsync({ galleryId: 'g', localUri: 'file:///b.jpg', tagIds: [] })).rejects.toThrow('corrupt');
  });
  expect(RNFS.unlink).toHaveBeenCalledTimes(1);
});

it('usePhotoUploadQueue starts when the user signs in', async () => {
  const db = makeTestDatabase();
  (RNFS.readFile as jest.Mock).mockResolvedValue('{}');
  (uploadPhotoFlow as jest.Mock).mockImplementation(async (galleryId: string) => ({ id: 's', galleryId, uploaderId: 'u1' }));
  await db.write(async () => {
    await db.get('photos').create((r: any) => { r.galleryId = 'g'; r.uploaderId = 'u1'; r.localUri = 'file:///x.jpg'; r.status = 'queued'; });
  });
  await renderHook(db, usePhotoUploadQueue);
  await act(() => sleep(30));
  expect(uploadPhotoFlow).not.toHaveBeenCalled();

  await act(async () => {
    useAuthStore.setState({ user: { id: 'u1' } as any, isAuthenticated: true });
    await sleep(50);
  });
  expect(uploadPhotoFlow).toHaveBeenCalledTimes(1);
});

it('useUploadRateLimit defaults to 200 and picks up the gallery limit when it changes', async () => {
  const db = makeTestDatabase();
  let gallery: any;
  await db.write(async () => { gallery = await db.get('galleries').create((r: any) => { r._raw.id = 'g'; }); });
  const hook = await renderHook(db, () => useUploadRateLimit('g'));
  await act(() => sleep(10));
  expect(hook.current.limit).toBe(200);
  await act(async () => {
    await db.write(async () => { await gallery.update((r: any) => { r.uploadLimitPerHour = 50; }); });
    await sleep(10);
  });
  expect(hook.current.limit).toBe(50);
});
