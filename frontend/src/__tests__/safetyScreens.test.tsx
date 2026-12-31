import React from 'react';
import { ActionSheetIOS, Alert, Linking, Platform, TextInput } from 'react-native';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DatabaseProvider } from '@nozbe/watermelondb/react';

const mockGoBack = jest.fn();
const mockBlock = jest.fn();
const mockUnblock = jest.fn();
const mockRemove = jest.fn();
const mockGallery = { current: { id: 'g', name: 'Trip', ownerId: 'owner' } as any };
let mockPhotos: any[] = [];
let mockBlockedUsers: any[] = [];

jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ goBack: mockGoBack, navigate: jest.fn() }),
  useRoute: () => ({ params: { galleryId: 'g', initialPhotoId: 'p1' } }),
}));
jest.mock('react-native-vector-icons/Ionicons', () => 'Icon');
jest.mock('react-native-fast-image', () => ({
  __esModule: true,
  default: Object.assign(() => null, { priority: {}, resizeMode: {} }),
}));
jest.mock('../services/api/safety.service', () => ({ createReport: jest.fn() }));
jest.mock('../services/api/photos.service', () => ({ getPhotoLikeStatus: jest.fn().mockResolvedValue({ liked: false, likeCount: 0 }) }));
jest.mock('../hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'me' }, register: jest.fn() }) }));
jest.mock('../hooks/useBlockedUsers', () => ({
  useBlockedUsers: () => ({ blockedUsers: mockBlockedUsers, blockedIds: new Set(mockBlockedUsers.map(u => u.id)), isReady: true }),
  useBlockUser: () => ({ mutate: mockBlock }),
  useUnblockUser: () => ({ mutate: mockUnblock }),
}));
jest.mock('../hooks/useGalleryData', () => ({
  useLocalGallery: () => ({ gallery: mockGallery.current, photos: mockPhotos }),
  useGallery: () => ({ gallery: mockGallery.current }),
  useDeletePhoto: () => ({ mutate: jest.fn() }),
  useDeleteGallery: () => ({ mutate: jest.fn() }),
}));
jest.mock('../hooks/useGalleryTagData', () => ({ useGalleryTags: () => ({ tags: [] }) }));
jest.mock('../hooks/useMembershipData', () => ({
  useMemberships: () => ({
    acceptedMembers: ['me', 'owner', 'bob'].map(id => ({ user: { id, name: id, handle: id }, membership: { role: 'MEMBER' } })),
  }),
  useMyMembership: () => ({ data: { role: 'ADMIN' } }),
  useDenyOrRemoveMember: () => ({ mutate: mockRemove }),
  usePromoteMember: () => ({ mutate: jest.fn() }),
  useLeaveGallery: () => ({ mutate: jest.fn() }),
  useUpdateMyMembership: () => ({ mutate: jest.fn() }),
}));
jest.mock('../components/UserInfoCard', () => 'UserInfoCard');
jest.mock('../features/gallery/components/SingleImageCarousel', () => 'Carousel');
jest.mock('../features/gallery/components/SingleImageFilmstrip', () => 'Filmstrip');
jest.mock('../features/gallery/components/SingleImageTagDropdown', () => 'TagDropdown');

import { makeTestDatabase } from './testDatabase';
import { createReport } from '../services/api/safety.service';
import { showActionMenu } from '../components/actionMenu';
import ReportModal from '../components/ReportModal';
import SingleImageHeader from '../features/gallery/components/SingleImageHeader';
import SingleImageScreen from '../features/gallery/screens/SingleImageScreen';
import GalleryDetailsScreen from '../features/gallery/screens/GalleryDetailsScreen';
import GalleryMembersScreen from '../features/gallery/screens/GalleryMembersScreen';
import MemberItem from '../features/gallery/components/MemberItem';
import BlockedUsersScreen from '../features/profile/screens/ProfileSettings/BlockedUsersScreen';
import RegisterScreen from '../features/auth/RegisterScreen';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const report = createReport as jest.Mock;
let renderer: ReactTestRenderer;
let sheet: jest.SpyInstance;
let alert: jest.SpyInstance;

const settle = () => act(async () => { await new Promise<void>(r => setTimeout(() => r(), 10)); });
const render = async (element: React.ReactElement) => {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0 }, mutations: { gcTime: 0 } } });
  await act(async () => {
    renderer = create(
      <DatabaseProvider database={makeTestDatabase()}>
        <QueryClientProvider client={client}>{element}</QueryClientProvider>
      </DatabaseProvider>,
    );
  });
  await settle();
  return renderer.root;
};
const textOf = (node: ReactTestInstance | string): string =>
  typeof node === 'string' ? node : node.children.map(textOf).join('');
/** Presses the innermost pressable element with this text. */
const press = async (root: ReactTestInstance, text: string) => {
  const matches = root.findAll(n => typeof n.props.onPress === 'function' && textOf(n) === text);
  expect(matches.length).toBeGreaterThan(0);
  await act(async () => { matches[matches.length - 1]!.props.onPress(); });
  await settle();
};
const choose = async (label: string) => {
  const [options, callback] = sheet.mock.calls[sheet.mock.calls.length - 1]!;
  await act(async () => { callback(options.options.indexOf(label)); });
};
const confirmAlert = async (label: string) => {
  const buttons = alert.mock.calls[alert.mock.calls.length - 1]![2];
  await act(async () => { buttons.find((b: any) => b.text === label).onPress(); });
};
const reportTarget = (root: ReactTestInstance) => root.findByType(ReportModal).props.target;

beforeEach(() => {
  jest.clearAllMocks();
  Platform.OS = 'ios';
  sheet = jest.spyOn(ActionSheetIOS, 'showActionSheetWithOptions').mockImplementation(() => {});
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  mockBlockedUsers = [];
  mockPhotos = [{ id: 'p1', uploaderId: 'bob', s3Url: 'u', status: 'synced' }];
  report.mockResolvedValue(undefined);
});
afterEach(async () => { await act(async () => { renderer?.unmount(); }); });

describe('SingleImageScreen', () => {
  it('reports the photo on screen', async () => {
    const root = await render(<SingleImageScreen />);
    await act(async () => { root.findByType(SingleImageHeader).props.onPressMore(); });
    await choose('Report photo');
    expect(reportTarget(root)).toEqual({ type: 'PHOTO', id: 'p1' });
  });

  it('blocks the uploader after confirmation and leaves the photo', async () => {
    const root = await render(<SingleImageScreen />);
    await act(async () => { root.findByType(SingleImageHeader).props.onPressMore(); });
    await choose('Block user');
    expect(mockBlock).not.toHaveBeenCalled();
    await confirmAlert('Block');
    expect(mockBlock).toHaveBeenCalledWith(expect.objectContaining({ id: 'bob' }));
    expect(mockGoBack).toHaveBeenCalled();
  });

  it('offers neither on your own photo', async () => {
    mockPhotos = [{ id: 'p1', uploaderId: 'me', s3Url: 'u', status: 'synced' }];
    const root = await render(<SingleImageScreen />);
    expect(root.findByType(SingleImageHeader).props.onPressMore).toBeUndefined();
  });
});

describe('GalleryMembersScreen', () => {
  const openMenu = async (handle: string) => {
    const root = await render(<GalleryMembersScreen />);
    const item = root.findAllByType(MemberItem).find(m => m.props.handle === handle)!;
    if (item.props.onPressRight) await act(async () => { item.props.onPressRight(); });
    return root;
  };

  it('offers admins management, report and block on another member', async () => {
    const root = await openMenu('bob');
    expect(sheet.mock.calls[0]![0].options).toEqual(['Cancel', 'Make admin', 'Remove from gallery', 'Report user', 'Block user']);
    await choose('Report user');
    expect(reportTarget(root)).toEqual({ type: 'USER', id: 'bob' });
    await choose('Remove from gallery');
    expect(mockRemove).not.toHaveBeenCalled();
    const confirm = alert.mock.calls.at(-1)![2].find((b: any) => b.text === 'Remove');
    await act(async () => { confirm.onPress(); });
    expect(mockRemove).toHaveBeenCalledWith({ galleryId: 'g', userId: 'bob' }, expect.anything());
  });

  it('lets you report or block the owner, but not remove them', async () => {
    await openMenu('owner');
    expect(sheet.mock.calls[0]![0].options).toEqual(['Cancel', 'Report user', 'Block user']);
  });

  it('has no menu on yourself, and offers unblock for someone blocked', async () => {
    await openMenu('me');
    expect(sheet).not.toHaveBeenCalled();
    await act(async () => { renderer.unmount(); });
    mockBlockedUsers = [{ id: 'bob' }];
    await openMenu('bob');
    await choose('Unblock user');
    expect(mockUnblock).toHaveBeenCalledWith({ id: 'bob' });
  });
});

it('GalleryDetailsScreen reports the gallery, unless you own it', async () => {
  let root = await render(<GalleryDetailsScreen />);
  await press(root, 'Report Gallery');
  expect(reportTarget(root)).toEqual({ type: 'GALLERY', id: 'g' });
  await act(async () => { renderer.unmount(); });

  mockGallery.current = { ...mockGallery.current, ownerId: 'me' };
  root = await render(<GalleryDetailsScreen />);
  expect(textOf(root)).not.toContain('Report Gallery');
  mockGallery.current = { ...mockGallery.current, ownerId: 'owner' };
});

describe('ReportModal', () => {
  const open = async () => {
    const onClose = jest.fn();
    const root = await render(<ReportModal target={{ type: 'PHOTO', id: 'p1' }} onClose={onClose} />);
    return { root, onClose };
  };

  it('needs a reason, then sends it with the details', async () => {
    const { root, onClose } = await open();
    await press(root, 'Send report');
    expect(report).not.toHaveBeenCalled();

    await press(root, 'Spam or scam');
    await act(async () => { root.findByType(TextInput).props.onChangeText('  see caption '); });
    await press(root, 'Send report');
    expect(report.mock.calls[0]![0]).toEqual({ targetType: 'PHOTO', targetId: 'p1', reason: 'SPAM', details: 'see caption' });
    expect(onClose).toHaveBeenCalled();
    expect(alert).toHaveBeenCalledWith('Report sent', expect.any(String));
  });

  it('stays open when sending fails', async () => {
    report.mockRejectedValue(new Error('offline'));
    const { root, onClose } = await open();
    await press(root, 'Spam or scam');
    await press(root, 'Send report');
    expect(onClose).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledWith('Could not send report', expect.any(String));
  });
});

it('Android menus keep every action within the three-button limit', () => {
  Platform.OS = 'android';
  const actions = ['A', 'B', 'C', 'D'].map(label => ({ label, onPress: jest.fn() }));
  showActionMenu('t', actions.slice(0, 3));
  showActionMenu('t', actions.slice(0, 2));
  showActionMenu('t', actions);
  alert.mock.calls.at(-1)![2][2].onPress();
  expect(alert.mock.calls.map(c => c[2].map((b: any) => b.text)))
    .toEqual([['A', 'B', 'C'], ['Cancel', 'A', 'B'], ['A', 'B', 'More…'], ['Cancel', 'C', 'D']]);
});

it('BlockedUsersScreen lists people and unblocks them', async () => {
  mockBlockedUsers = [{ id: 'bob', name: 'Bob', handle: 'bob' }];
  const root = await render(<BlockedUsersScreen />);
  expect(textOf(root)).toContain('Bob');
  await press(root, 'Unblock');
  expect(mockUnblock).toHaveBeenCalledWith(mockBlockedUsers[0]);
});

it('RegisterScreen links to the terms and privacy policy', async () => {
  const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
  const root = await render(<RegisterScreen />);
  expect(textOf(root)).toContain('By creating an account you agree to our Terms and Privacy Policy');
  expect(textOf(root)).toContain('objectionable content or abusive users');
  await press(root, 'Terms');
  await press(root, 'Privacy Policy');
  expect(openURL.mock.calls.map(c => c[0])).toEqual(['https://focal.app/terms', 'https://focal.app/privacy']);
});
