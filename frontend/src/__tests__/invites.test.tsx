import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DatabaseProvider } from '@nozbe/watermelondb/react';
import type { Database } from '@nozbe/watermelondb';
import { Alert, Share, TextInput, TouchableOpacity } from 'react-native';
import { makeTestDatabase } from './testDatabase';
import apiClient from '../services/apiClient';
import Gallery from '../db/models/Gallery';
import Group from '../db/models/Group';
import JoinGalleryScreen from '../features/join/JoinGalleryScreen';
import JoinGroupScreen from '../features/join/JoinGroupScreen';
import ScanJoinScreen from '../features/join/ScanJoinScreen';
import ShareGalleryScreen from '../features/gallery/screens/ShareGalleryScreen';
import ShareGroupScreen from '../features/groups/screens/ShareGroupScreen';
import { parseUrl } from '../hooks/useDeepLinks';
import { formatJoinCode, parseJoinCode } from '../features/join/joinCode';

const mockNavigate = jest.fn();
const mockDispatch = jest.fn();
let mockScan: (codes: { value: string }[]) => void;
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: mockNavigate, getParent: () => ({ dispatch: mockDispatch }) }),
  useRoute: () => ({ params: { galleryId: 'g1', groupId: 'c1' } }),
  useFocusEffect: () => {},
  createNavigationContainerRef: () => ({}),
  StackActions: { replace: (name: string, params: object) => ({ replace: name, params }) },
}));
jest.mock('react-native-vision-camera', () => ({
  Camera: 'Camera',
  useCameraDevice: () => ({ id: 'back' }),
  useCameraPermission: () => ({ hasPermission: true, requestPermission: jest.fn() }),
  useCodeScanner: (options: any) => { mockScan = options.onCodeScanned; return options; },
}));
jest.mock('../services/apiClient', () => ({
  __esModule: true,
  default: { get: jest.fn(), post: jest.fn(), put: jest.fn(), delete: jest.fn() },
}));
jest.mock('react-native-qrcode-svg', () => 'QRCode');
jest.mock('react-native-fast-image', () => 'FastImage');
jest.mock('react-native-vector-icons/Ionicons', () => 'Ionicons');

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const api = apiClient as unknown as Record<'get' | 'post', jest.Mock>;
const httpError = (status: number, message?: string) =>
  Object.assign(new Error(`HTTP ${status}`), { response: { status, data: { message } } });

let renderer: ReactTestRenderer;
let queryClient: QueryClient;
let database: Database;

const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
const render = async (screen: React.ReactElement) => {
  await act(async () => {
    renderer = create(
      <DatabaseProvider database={database}>
        <QueryClientProvider client={queryClient}>{screen}</QueryClientProvider>
      </DatabaseProvider>,
    );
  });
  await flush();
};
const text = () => JSON.stringify(renderer.toJSON());
const press = async (label: string) => {
  const button = renderer.root.findAllByType(TouchableOpacity)
    .filter(b => b.props.accessibilityLabel === label || b.findAll(n => n.props.children === label).length)
    .pop()!;
  await act(async () => { await button.props.onPress(); });
  await flush();
};

const preview = { type: 'gallery', id: 'g1', name: 'Beach Trip', iconUrl: null, memberCount: 3, isMember: false };
const gallery = { id: 'g1', name: 'Beach Trip', type: 'GROUP', ownerId: 'u2', photoCount: 0, memberCount: 4 };
const group = { id: 'c1', name: 'Family', ownerId: 'u2', memberCount: 2, galleryCount: 0 };

beforeEach(() => {
  ['log', 'warn', 'error'].forEach(m => jest.spyOn(console, m as any).mockImplementation(() => {}));
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  mockNavigate.mockReset();
  mockDispatch.mockReset();
  api.get.mockReset().mockImplementation(async (url: string) => ({ data: url.includes('communities') ? group : gallery }));
  api.post.mockReset();
  database = makeTestDatabase();
  queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity }, mutations: { gcTime: 0 } } });
});
afterEach(async () => {
  await act(async () => { renderer?.unmount(); });
  queryClient.clear();
  jest.restoreAllMocks();
});

describe('parsing invites', () => {
  it('reads links, including inside a whole shared message', () => {
    expect(parseUrl('https://focal.app/gallery/join/g1?x=1')).toEqual({ type: 'gallery', id: 'g1' });
    expect(parseUrl('focal://group/join/c1')).toEqual({ type: 'group', id: 'c1' });
    expect(parseUrl('Join!\nhttps://focal.app/gallery/join/g1\nOr enter the code')).toEqual({ type: 'gallery', id: 'g1' });
    expect(parseUrl('https://focal.app/privacy')).toBeNull();
  });

  it('reads codes in any case, with spaces or dashes', () => {
    expect(parseJoinCode(' abcd - efgh ')).toBe('ABCDEFGH');
    expect(parseJoinCode(formatJoinCode('ABCDEFGH'))).toBe('ABCDEFGH');
    expect(parseJoinCode('ABCDEFG')).toBeNull();
    expect(parseJoinCode('ABCDEFG0')).toBeNull();
  });
});

describe('join screens', () => {
  it('shows a spinner, then the name and member count', async () => {
    let resolve!: (value: object) => void;
    api.post.mockReturnValue(new Promise(r => { resolve = r; }));
    await render(<JoinGalleryScreen />);
    expect(text()).toContain('Loading invite');
    await act(async () => { resolve({ data: preview }); });
    await flush();
    expect(api.post).toHaveBeenCalledWith('/api/v1/join/preview', { type: 'gallery', id: 'g1' });
    expect(text()).toContain('Beach Trip');
    expect(text()).toContain('3 members');
  });

  it('joins, stores the gallery, refreshes the list and replaces the join flow', async () => {
    api.post.mockResolvedValue({ data: preview });
    // Left over from being refused before joining; it would stop the screen from loading.
    await queryClient.prefetchQuery({ queryKey: ['gallery', 'g1', 'meta'], queryFn: () => { throw new Error('404'); }, retry: false });
    await render(<JoinGalleryScreen />);
    const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
    await press('Join Gallery');

    expect(api.post).toHaveBeenCalledWith('/api/v1/galleries/g1/join');
    expect((await database.collections.get<Gallery>('galleries').find('g1')).name).toBe('Beach Trip');
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['galleries'] });
    expect(queryClient.getQueryState(['gallery', 'g1', 'meta'])).toBeUndefined();
    expect(mockDispatch).toHaveBeenCalledWith({ replace: 'Gallery', params: { screen: 'Gallery', params: { galleryId: 'g1' } } });
  });

  it('does the same for groups', async () => {
    api.post.mockResolvedValue({ data: { ...preview, type: 'group', id: 'c1', name: 'Family', memberCount: 1 } });
    await render(<JoinGroupScreen />);
    expect(text()).toContain('1 member"');
    await press('Join Group');
    expect(api.post).toHaveBeenCalledWith('/api/v1/communities/c1/join');
    expect((await database.collections.get<Group>('communities').find('c1')).name).toBe('Family');
    expect(mockDispatch).toHaveBeenCalledWith({ replace: 'GroupFlow', params: { screen: 'Group', params: { groupId: 'c1' } } });
  });

  it('still opens the gallery when its details cannot be fetched after joining', async () => {
    api.post.mockResolvedValue({ data: preview });
    api.get.mockRejectedValue(new Error('Network Error'));
    await render(<JoinGalleryScreen />);
    await press('Join Gallery');
    expect(mockDispatch).toHaveBeenCalledTimes(1);
  });

  it('opens it without joining again when already a member', async () => {
    api.post.mockResolvedValue({ data: { ...preview, isMember: true } });
    await render(<JoinGalleryScreen />);
    expect(text()).toContain('already a member');
    await press('Open Gallery');
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(mockDispatch).toHaveBeenCalledTimes(1);
  });

  it('tells a dead invite apart from a failed request, which can be retried', async () => {
    api.post.mockRejectedValue(httpError(404));
    await render(<JoinGalleryScreen />);
    expect(text()).toContain('Invite not found');
    expect(text()).not.toContain('Try Again');
    await act(async () => { renderer.unmount(); });
    queryClient.clear();

    api.post.mockRejectedValueOnce(new Error('Network Error')).mockResolvedValue({ data: preview });
    await render(<JoinGalleryScreen />);
    expect(text()).toContain('Could not load invite');
    await press('Try Again');
    expect(text()).toContain('Beach Trip');
  });

  it('stays put and explains when joining fails', async () => {
    api.post.mockResolvedValueOnce({ data: preview }).mockRejectedValue(httpError(500, 'Nope'));
    await render(<JoinGalleryScreen />);
    await press('Join Gallery');
    expect(Alert.alert).toHaveBeenCalledWith('Error', 'Nope');
    expect(mockDispatch).not.toHaveBeenCalled();
  });
});

describe('scan and manual entry', () => {
  const submit = async (value: string) => {
    await act(async () => { renderer.root.findByType(TextInput).props.onChangeText(value); });
    await press('Continue');
  };

  it('looks up a loosely typed code and hands the result to the join screen', async () => {
    api.post.mockResolvedValue({ data: preview });
    await render(<ScanJoinScreen />);
    await submit(' abcd efgh ');
    expect(api.post).toHaveBeenCalledWith('/api/v1/join/preview', { code: 'ABCDEFGH' });
    expect(mockNavigate).toHaveBeenCalledWith('JoinGallery', { galleryId: 'g1' });
    expect(queryClient.getQueryData(['invite-preview', 'gallery', 'g1'])).toEqual(preview);
  });

  it('accepts a link without spending a code lookup', async () => {
    await render(<ScanJoinScreen />);
    await submit('https://focal.app/group/join/c1');
    expect(mockNavigate).toHaveBeenCalledWith('JoinGroup', { groupId: 'c1' });
    expect(api.post).not.toHaveBeenCalled();
  });

  it('opens the join screen for a scanned QR code', async () => {
    await render(<ScanJoinScreen />);
    act(() => mockScan([{ value: 'https://focal.app/gallery/join/g1' }]));
    expect(mockNavigate).toHaveBeenCalledWith('JoinGallery', { galleryId: 'g1' });
  });

  it('explains malformed input, unknown codes and the attempt limit', async () => {
    await render(<ScanJoinScreen />);
    await submit('hello');
    expect(api.post).not.toHaveBeenCalled();
    expect(Alert.alert).toHaveBeenLastCalledWith('Invalid Invite', expect.any(String));

    api.post.mockRejectedValueOnce(httpError(404));
    await submit('ABCDEFGH');
    expect(Alert.alert).toHaveBeenLastCalledWith('Code Not Found', expect.any(String));

    api.post.mockRejectedValueOnce(httpError(429, 'Too many attempts.'));
    await submit('ABCDEFGH');
    expect(Alert.alert).toHaveBeenLastCalledWith('Error', 'Too many attempts.');
    expect(mockNavigate).not.toHaveBeenCalled();
  });
});

describe.each([
  ['gallery', ShareGalleryScreen, '/api/v1/galleries/g1/share-link'],
  ['group', ShareGroupScreen, '/api/v1/communities/c1/share-link'],
])('sharing a %s', (type, Screen, url) => {
  const shareLink = `https://focal.app/${type}/join/x`;

  it('shows the code and shares it alone or with the link', async () => {
    const share = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' });
    const details = api.get.getMockImplementation()!;
    api.get.mockImplementation(async (u: string) => (u === url ? { data: { shareLink, joinCode: 'ABCDEFGH' } } : details(u)));
    await render(<Screen />);
    expect(text()).toContain('ABCD-EFGH');

    await press('ABCD-EFGH');
    expect(share).toHaveBeenLastCalledWith({ message: 'ABCD-EFGH' });
    await press('Share Invite Link');
    const { message } = share.mock.lastCall![0] as { message: string };
    expect(message).toContain(shareLink);
    expect(message).toContain('ABCD-EFGH');
  });

  it('still offers the link when no code could be fetched', async () => {
    api.get.mockRejectedValue(new Error('Network Error'));
    await render(<Screen />);
    expect(text()).not.toContain('Join code');
    expect(text()).toContain('Share Invite Link');
  });
});
