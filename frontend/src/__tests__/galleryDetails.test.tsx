import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DatabaseProvider } from '@nozbe/watermelondb/react';
import { makeTestDatabase } from './testDatabase';
import apiClient from '../services/apiClient';
import { useCreateGallery } from '../hooks/useGalleryData';
import { syncCommunityGalleries, syncGalleries, syncGalleryDetails } from '../services/sync/gallery.sync';

jest.mock('../services/apiClient', () => ({
  __esModule: true,
  default: { get: jest.fn(), post: jest.fn(), put: jest.fn(), delete: jest.fn() },
}));
jest.mock('../services/socketClient', () => ({ getSocket: jest.fn(), socketEvents: { on: jest.fn(), off: jest.fn() } }));
jest.mock('../hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const api = apiClient as unknown as Record<'post' | 'put', jest.Mock>;
const gallery = { id: 'g1', name: 'Trip', type: 'GROUP', ownerId: 'u1', communityId: 'c1' } as any;
const input = { galleryData: { name: 'Trip', type: 'GROUP' as const }, imageUri: 'file:///cover.png' };

beforeEach(() => {
  ['log', 'warn', 'error'].forEach(m => jest.spyOn(console, m as any).mockImplementation(() => {}));
  api.post.mockReset();
  api.put.mockReset();
});

describe('gallery description', () => {
  it.each([
    ['list', (db: any, g: any) => syncGalleries(db, [g])],
    ['details', (db: any, g: any) => syncGalleryDetails(db, g)],
    ['group', (db: any, g: any) => syncCommunityGalleries(db, [g], 'c1')],
  ])('is stored, changed and cleared by the %s sync', async (_name, sync) => {
    const db = makeTestDatabase();
    const stored = async () => ((await db.get('galleries').find('g1')) as any).description;
    await sync(db, { ...gallery, description: 'First' });
    expect(await stored()).toBe('First');
    await sync(db, { ...gallery, description: 'Second' });
    expect(await stored()).toBe('Second');
    await sync(db, { ...gallery, description: null });
    expect(await stored()).toBeNull();
  });
});

describe('creating a gallery with a cover', () => {
  let renderer: ReactTestRenderer;
  let put: jest.Mock;

  const createWithCover = async () => {
    let mutate: ReturnType<typeof useCreateGallery>['mutateAsync'];
    const Probe = () => { mutate = useCreateGallery().mutateAsync; return null; };
    await act(async () => {
      renderer = create(
        <DatabaseProvider database={makeTestDatabase()}>
          <QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { gcTime: 0 } } })}><Probe /></QueryClientProvider>
        </DatabaseProvider>,
      );
    });
    let result: any;
    await act(async () => { result = await mutate(input); });
    return result;
  };

  beforeEach(() => {
    put = jest.fn(async () => ({ ok: true }));
    globalThis.fetch = jest.fn(async (url: string, init?: object) =>
      init ? put(url, init) : { blob: async () => ({ type: 'image/png' }) }) as any;
    api.post.mockImplementation(async (url: string) => ({
      data: url.endsWith('/icon/presign') ? { presignedUrl: 'https://signed', finalUrl: 'https://cdn/icon.png' } : { gallery },
    }));
    api.put.mockResolvedValue({ data: { ...gallery, iconUrl: 'https://cdn/icon.png' } });
  });
  afterEach(async () => { await act(async () => { renderer.unmount(); }); });

  it('uploads a PNG with the type its URL was signed for, then saves it', async () => {
    const result = await createWithCover();
    expect(api.post).toHaveBeenCalledWith('/api/v1/galleries/g1/icon/presign', { contentType: 'image/png' });
    expect(put.mock.calls[0][1].headers).toEqual({ 'Content-Type': 'image/png' });
    expect(api.put).toHaveBeenCalledWith('/api/v1/galleries/g1', { iconUrl: 'https://cdn/icon.png' });
    expect(result.iconUrl).toBe('https://cdn/icon.png');
  });

  it('still returns the gallery if the cover fails to upload', async () => {
    put.mockResolvedValue({ ok: false, status: 403, text: async () => '' });
    const result = await createWithCover();
    expect(result).toMatchObject({ id: 'g1', iconUploadFailed: true });
    expect(api.put).not.toHaveBeenCalled();
  });
});
