import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DatabaseProvider } from '@nozbe/watermelondb/react';
import type { Database } from '@nozbe/watermelondb';
import NetInfo from '@react-native-community/netinfo';
import RNFS from 'react-native-fs';
import { TextInput, TouchableOpacity } from 'react-native';
import { makeTestDatabase } from './testDatabase';
import apiClient from '../services/apiClient';
import Photo from '../db/models/Photo';
import GalleriesListScreen from '../features/galleries/screens/GalleriesListScreen';
import GroupsListScreen from '../features/groups/screens/GroupsListScreen';
import CellularUploadNotice from '../features/gallery/components/CellularUploadNotice';
import HelpCenterScreen from '../features/profile/screens/HelpCenterScreen';
import { useAuthStore } from '../stores/auth.store';

jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: jest.fn() }),
  createNavigationContainerRef: () => ({}),
}));
jest.mock('../services/apiClient', () => ({
  __esModule: true,
  default: { get: jest.fn(), post: jest.fn(), put: jest.fn(), delete: jest.fn() },
}));
jest.mock('../features/galleries/components/GalleryListItem', () => 'GalleryListItem');
jest.mock('react-native-vector-icons/Ionicons', () => 'Ionicons');
jest.mock('react-native-fast-image', () => 'FastImage');

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const api = apiClient as unknown as Record<'get', jest.Mock>;
let renderer: ReactTestRenderer;
let queryClient: QueryClient;
let database: Database;

const wait = (ms = 20) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });
const render = async (screen: React.ReactElement) => {
  await act(async () => {
    renderer = create(
      <DatabaseProvider database={database}>
        <QueryClientProvider client={queryClient}>{screen}</QueryClientProvider>
      </DatabaseProvider>,
    );
  });
  await wait();
};
// Collects what is shown; the lists' other props hold records that can't be serialised.
const collect = (node: any): string => {
  if (node === null || typeof node === 'string') return node ?? '';
  if (Array.isArray(node)) return node.map(collect).join('|');
  return [node.props.title ?? '', collect(node.children)].join('|');
};
const text = () => collect(renderer.toJSON());

beforeEach(() => {
  ['log', 'warn', 'error'].forEach(m => jest.spyOn(console, m as any).mockImplementation(() => {}));
  database = makeTestDatabase();
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
});
afterEach(async () => {
  await act(async () => { renderer.unmount(); });
  queryClient.clear();
});

describe.each([
  ['galleries', GalleriesListScreen, 'Tap + to create', (names: string[]) =>
    names.map(name => ({ id: name, name, type: 'GROUP', ownerId: 'u1', photoCount: 0, memberCount: 1, createdAt: '2026-01-01' }))],
  ['groups', GroupsListScreen, 'No groups yet', (names: string[]) => ({
    owned: names.map(name => ({ id: name, name, ownerId: 'u1', memberCount: 1, galleryCount: 0, createdAt: '2026-01-01' })),
    memberships: [],
  })],
])('searching %s', (_name, Screen, emptyText, respond) => {
  const type = async (value: string) => {
    await act(async () => { renderer.root.findByType(TextInput).props.onChangeText(value); });
    await wait(350); // the galleries list waits for a pause in typing
  };

  it('does not claim the list is empty while loading or after a failure', async () => {
    let fail: (error: Error) => void = () => {};
    api.get.mockReturnValue(new Promise((_resolve, reject) => { fail = reject; }));
    await render(<Screen />);
    expect(text()).not.toContain(emptyText);
    await act(async () => { fail(new Error('offline')); });
    await wait();
    expect(text()).toContain("Couldn't load");
    expect(text()).not.toContain(emptyText);
  });

  it('filters the list, says when nothing matches and keeps the same input throughout', async () => {
    api.get.mockResolvedValue({ data: respond(['Beach Trip', 'Family']) });
    await render(<Screen />);
    // The same native node means the keyboard and focus survive each change.
    const input = renderer.root.findByType(TextInput).instance ?? renderer.root.findByType(TextInput);
    expect(text()).toContain('Beach Trip');

    await type('fam');
    expect(text()).toContain('Family');
    expect(text()).not.toContain('Beach Trip');

    await type('zzz');
    expect(text()).toContain('No results');
    expect(text()).not.toContain(emptyText);

    await type('');
    expect(text()).toContain('Beach Trip');
    expect(renderer.root.findByType(TextInput).instance ?? renderer.root.findByType(TextInput)).toBe(input);
  });

  it('keeps the usual empty state when there is nothing to search', async () => {
    api.get.mockResolvedValue({ data: respond([]) });
    await render(<Screen />);
    expect(text()).toContain(emptyText);
    expect(text()).not.toContain('No results');
  });
});

describe('cellular upload notice', () => {
  let network: (state: object) => void;
  const setNetwork = (type: string, isConnected = true) => act(async () => { network({ type, isConnected }); });
  const addPhoto = async (fields: Partial<{ status: string; uploaderId: string; galleryId: string; retryAfter: number }>) => {
    await act(async () => {
      await database.write(() => database.collections.get<Photo>('photos').create(photo => {
        Object.assign(photo, { galleryId: 'g1', uploaderId: 'u1', status: 'queued', ...fields });
      }));
    });
    await wait();
  };

  beforeEach(async () => {
    (NetInfo.addEventListener as jest.Mock).mockImplementation(listener => { network = listener; return jest.fn(); });
    (RNFS.exists as jest.Mock).mockResolvedValue(false);
    (RNFS.writeFile as jest.Mock).mockClear();
    useAuthStore.setState({ user: { id: 'u1' } as any });
    await render(<CellularUploadNotice galleryId="g1" top={0} />);
  });
  afterEach(() => { (RNFS.exists as jest.Mock).mockResolvedValue(true); });

  it('appears only while this user has photos here that wait for Wi-Fi', async () => {
    await setNetwork('cellular');
    expect(renderer.toJSON()).toBeNull();

    await addPhoto({ status: 'synced' });
    await addPhoto({ uploaderId: 'someone-else' });
    await addPhoto({ galleryId: 'other' });
    await addPhoto({ status: 'sync_pending', retryAfter: Date.now() + 60_000 });
    expect(renderer.toJSON()).toBeNull();

    await addPhoto({});
    expect(text()).toContain('1 photo waiting for Wi-Fi');
    await addPhoto({ status: 'upload_failed' });
    expect(text()).toContain('2 photos waiting for Wi-Fi');

    await setNetwork('wifi');
    expect(renderer.toJSON()).toBeNull();
    await setNetwork('cellular', false);
    expect(renderer.toJSON()).toBeNull();
  });

  it('turns on cellular uploads and goes away', async () => {
    await setNetwork('cellular');
    await addPhoto({});
    await act(async () => { renderer.root.findByType(TouchableOpacity).props.onPress(); });
    await wait();
    const saved = JSON.parse((RNFS.writeFile as jest.Mock).mock.calls[0][1]);
    expect(saved.syncOverCellular).toBe(true);
    expect(renderer.toJSON()).toBeNull();
  });
});

it('answers the FAQ with how the app works now', async () => {
  await render(<HelpCenterScreen />);
  const items = renderer.root.findAllByType(TouchableOpacity).slice(0, 7);
  for (const item of items) await act(async () => { item.props.onPress(); });
  expect(text()).toContain('Galleries tab');
  expect(text()).toContain('join code');
  expect(text()).toContain('while the app is open');
  expect(text()).not.toMatch(/post permissions|background sync|\+ button on the Groups tab/);
});
