import React from 'react';
import { Alert } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DatabaseProvider } from '@nozbe/watermelondb/react';
import RNFS from 'react-native-fs';

jest.mock('../services/api/safety.service', () => ({
  getBlockedUsers: jest.fn(),
  blockUser: jest.fn(),
  unblockUser: jest.fn(),
}));
jest.mock('../services/api/photos.service', () => ({ fetchPhotoChanges: jest.fn().mockRejectedValue(new Error('offline')) }));
jest.mock('../services/api/gallery.service', () => ({
  getGalleryDetails: jest.fn().mockRejectedValue(new Error('offline')),
  getRateLimitState: jest.fn().mockResolvedValue(null),
}));

import { makeTestDatabase } from './testDatabase';
import * as api from '../services/api/safety.service';
import { loadBlockList, saveBlockList } from '../services/blockList.service';
import { wipeLocalData } from '../services/localData';
import { useAuthStore } from '../stores/auth.store';
import { useBlockedUsers, useBlockUser, useUnblockUser } from '../hooks/useBlockedUsers';
import { useGallery, useLocalGallery } from '../hooks/useGalleryData';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const getBlockedUsers = api.getBlockedUsers as jest.Mock;
const blockUser = api.blockUser as jest.Mock;
const unblockUser = api.unblockUser as jest.Mock;
const fs = RNFS as unknown as Record<'exists' | 'readFile' | 'writeFile' | 'unlink', jest.Mock>;
const bob = { id: 'bob', name: 'Bob' };

let file: string | null;
let renderer: ReactTestRenderer;
let queryClient: QueryClient;
const settle = (ms = 30) => act(async () => { await new Promise<void>(r => setTimeout(() => r(), ms)); });

const render = async <T,>(hook: () => T, db = makeTestDatabase()) => {
  const result = { all: [] as T[], get current() { return this.all[this.all.length - 1]!; } };
  const Probe = () => { result.all.push(hook()); return null; };
  queryClient = new QueryClient({ defaultOptions: { mutations: { gcTime: 0 } } });
  await act(async () => {
    renderer = create(
      <DatabaseProvider database={db}>
        <QueryClientProvider client={queryClient}><Probe /></QueryClientProvider>
      </DatabaseProvider>,
    );
  });
  await settle();
  return result;
};

const galleryWithPhotos = async () => {
  const db = makeTestDatabase();
  await db.write(async () => {
    await db.get<any>('galleries').create(r => { r._raw.id = 'g'; });
    for (const uploader of ['me', 'bob', 'cat']) {
      await db.get<any>('photos').create(r => { r._raw.id = `p-${uploader}`; r.galleryId = 'g'; r.uploaderId = uploader; r.status = 'synced'; });
    }
  });
  return db;
};
const photoIds = (result: { photos: { id: string }[] }) => result.photos.map(p => p.id).sort();

beforeEach(() => {
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
  file = null;
  fs.exists.mockImplementation(async () => file !== null);
  fs.readFile.mockImplementation(async () => file);
  fs.writeFile.mockImplementation(async (_path: string, data: string) => { file = data; });
  fs.unlink.mockImplementation(async () => { file = null; });
  getBlockedUsers.mockReset().mockResolvedValue([]);
  blockUser.mockReset().mockResolvedValue(undefined);
  unblockUser.mockReset().mockResolvedValue(undefined);
  useAuthStore.setState({ user: { id: 'me' } as any, isAuthenticated: true });
});
afterEach(async () => {
  await act(async () => { renderer?.unmount(); });
  queryClient?.clear();
  useAuthStore.getState().logout();
  jest.restoreAllMocks();
});

describe('saved block list', () => {
  it('is only returned to the user it belongs to', async () => {
    await saveBlockList('me', [bob]);
    expect(await loadBlockList('me')).toEqual([bob]);
    expect(await loadBlockList('someone-else')).toEqual([]);
  });

  it('treats a damaged file as empty', async () => {
    file = '{"userId":"me"';
    expect(await loadBlockList('me')).toEqual([]);
  });

  it('is erased on logout', async () => {
    await saveBlockList('me', [bob]);
    await wipeLocalData(makeTestDatabase(), new QueryClient());
    expect(file).toBeNull();
  });
});

describe('hiding photos', () => {
  it.each([['grid', useGallery], ['pager', useLocalGallery]])('%s leaves out blocked users', async (_name, hook) => {
    getBlockedUsers.mockResolvedValue([bob]);
    const result = await render(() => hook('g'), await galleryWithPhotos());
    expect(photoIds(result.current)).toEqual(['p-cat', 'p-me']);
  });

  it('works offline from the saved list, never flashing the photo', async () => {
    getBlockedUsers.mockRejectedValue(new Error('offline'));
    await saveBlockList('me', [bob]);
    const result = await render(() => useLocalGallery('g'), await galleryWithPhotos());
    expect(photoIds(result.current)).toEqual(['p-cat', 'p-me']);
    expect(result.all.some(r => photoIds(r).includes('p-bob'))).toBe(false);
  });

  it('shows everything when offline with nothing saved', async () => {
    getBlockedUsers.mockRejectedValue(new Error('offline'));
    const result = await render(() => useLocalGallery('g'), await galleryWithPhotos());
    expect(photoIds(result.current)).toHaveLength(3);
  });
});

describe('blocking and unblocking', () => {
  const useAll = () => ({ list: useBlockedUsers(), block: useBlockUser(), unblock: useUnblockUser(), photos: useLocalGallery('g').photos });

  it('hides photos before the server answers, then saves the list', async () => {
    let finish!: () => void;
    blockUser.mockReturnValue(new Promise<void>(r => { finish = r; }));
    const result = await render(useAll, await galleryWithPhotos());
    await act(async () => { result.current.block.mutate(bob); });
    await settle();
    expect(photoIds(result.current)).toEqual(['p-cat', 'p-me']);

    getBlockedUsers.mockRejectedValue(new Error('offline'));
    await act(async () => { finish(); });
    await settle();
    expect(await loadBlockList('me')).toEqual([bob]);
    expect(photoIds(result.current)).toEqual(['p-cat', 'p-me']);
  });

  it('puts the photos back and says so if blocking fails', async () => {
    blockUser.mockRejectedValue(new Error('offline'));
    const result = await render(useAll, await galleryWithPhotos());
    await act(async () => { result.current.block.mutate(bob); });
    await settle();
    expect(photoIds(result.current)).toHaveLength(3);
    expect(Alert.alert).toHaveBeenCalledWith('Could not block user', expect.any(String));
  });

  it('unblocking brings the photos back', async () => {
    getBlockedUsers.mockResolvedValueOnce([bob]).mockResolvedValue([]);
    const result = await render(useAll, await galleryWithPhotos());
    expect(photoIds(result.current)).toEqual(['p-cat', 'p-me']);
    await act(async () => { result.current.unblock.mutate(bob); });
    await settle();
    expect(photoIds(result.current)).toHaveLength(3);
    expect(await loadBlockList('me')).toEqual([]);
  });
});
