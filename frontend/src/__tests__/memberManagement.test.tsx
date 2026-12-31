import React from 'react';
import { ActionSheetIOS, Alert, Switch, Text, TextInput, TouchableOpacity } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DatabaseProvider } from '@nozbe/watermelondb/react';

const mockNavigate = jest.fn();
const mockGoBack = jest.fn();
let mockUserId = 'owner';
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: mockNavigate, goBack: mockGoBack }),
  useRoute: () => ({ params: { galleryId: 'g1', groupId: 'c1' } }),
}));
jest.mock('@react-navigation/native-stack', () => ({
  createNativeStackNavigator: () => ({ Navigator: 'Navigator', Screen: 'Screen' }),
}));
jest.mock('react-native-vector-icons/Ionicons', () => 'Icon');
jest.mock('react-native-linear-gradient', () => 'LinearGradient');
jest.mock('react-native-fast-image', () => ({
  __esModule: true,
  default: Object.assign(() => null, { resizeMode: { cover: 'cover' }, priority: { normal: 'normal', high: 'high' } }),
}));
jest.mock('../services/apiClient', () => ({
  __esModule: true,
  default: { get: jest.fn(), post: jest.fn(), put: jest.fn(), delete: jest.fn() },
}));
jest.mock('../services/socketClient', () => ({ getSocket: jest.fn(), socketEvents: { on: jest.fn(), off: jest.fn() } }));
jest.mock('../hooks/useAuth', () => ({ useAuth: () => ({ user: { id: mockUserId } }) }));
jest.mock('../hooks/useImagePicker', () => ({ useImagePicker: () => ({ pickImages: jest.fn() }) }));
jest.mock('../services/sync/galleryPhotos.sync', () => ({ syncGalleryPhotos: jest.fn() }));
jest.mock('../components/UserInfoCard', () => 'UserInfoCard');
// Screens the navigators register but these tests don't render
jest.mock('../features/gallery/screens/GalleryScreen', () => 'GalleryScreen');
jest.mock('../features/gallery/screens/SingleImageScreen', () => 'SingleImageScreen');
jest.mock('../features/gallery/screens/ShareGalleryScreen', () => 'ShareGalleryScreen');
jest.mock('../features/groups/screens/ShareGroupScreen', () => 'ShareGroupScreen');

import apiClient from '../services/apiClient';
import GalleryStack from '../navigation/GalleryStack';
import GroupStack from '../navigation/GroupStack';
import CreateGalleryDetailsScreen from '../features/galleries/screens/CreateGalleryDetailsScreen';
import AddGalleryMembersScreen from '../features/gallery/screens/AddGalleryMembersScreen';
import GalleryDetailsScreen from '../features/gallery/screens/GalleryDetailsScreen';
import GalleryMembersScreen from '../features/gallery/screens/GalleryMembersScreen';
import EditAddMembersPermissionScreen from '../features/gallery/screens/GallerySettings/EditAddMembersPermissionScreen';
import EditGalleryDeletePermissionScreen from '../features/gallery/screens/GallerySettings/EditDeletePermissionScreen';
import AddGroupMembersScreen from '../features/groups/screens/AddGroupMembersScreen';
import GroupMemberScreen from '../features/groups/screens/GroupMemberScreen';
import EditAddPermissionScreen from '../features/groups/screens/GroupSettings/EditAddPermissionScreen';
import EditGroupDeletePermissionScreen from '../features/groups/screens/GroupSettings/EditDeleteMemberPermissionScreen';
import { makeTestDatabase } from './testDatabase';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
jest.setTimeout(60_000);
const api = apiClient as unknown as Record<'get' | 'post' | 'put' | 'delete', jest.Mock>;
const GALLERY = '/api/v1/galleries/g1';
const GROUP = '/api/v1/communities/c1';

let renderer: ReactTestRenderer;
let client: QueryClient;
let alert: jest.SpyInstance;
let sheet: jest.SpyInstance;
// What the fake server holds
let settings: { addPermission: string; deletePermission: string };
let members: { user: any; membership: any }[];

const person = (id: string, name: string, role: string) => ({
  user: { id, name, handle: id },
  membership: { id: `m-${id}`, joinedAt: '2024-01-01T00:00:00.000Z', role, isMuted: false },
});
const refused = (message: string) => Object.assign(new Error('Request failed'), { response: { status: 403, data: { message } } });

const waitFor = async (check: () => unknown) => {
  const deadline = Date.now() + 10_000;
  for (;;) {
    await act(async () => { await new Promise<void>(r => setTimeout(() => r(), 5)); });
    try { await check(); return; } catch (error) { if (Date.now() > deadline) throw error; }
  }
};
const settle = () => waitFor(() => expect(client.isFetching() + client.isMutating()).toBe(0));
const render = async (element: React.ReactElement) => {
  // The signed-in user's own row comes from their profile, not from the member list
  const database = makeTestDatabase();
  const me = members.find(m => m.user.id === mockUserId)!.user;
  await database.write(() => database.get<any>('users').create(r => {
    r._raw.id = me.id; r.name = me.name; r.handle = me.handle;
  }));
  await act(async () => {
    renderer = create(
      <DatabaseProvider database={database}>
        <QueryClientProvider client={client}>{element}</QueryClientProvider>
      </DatabaseProvider>,
    );
  });
  await settle();
};
const textOf = (node: any): string =>
  typeof node === 'string' ? node : (node?.children ?? []).map(textOf).join('');
const screenText = () => renderer.root.findAllByType(Text).map(textOf).join('|');
const button = (label: string) => renderer.root.findAllByType(TouchableOpacity)
  .find(b => b.props.accessibilityLabel === label || textOf(b).includes(label));
const press = async (label: string) => {
  const target = button(label);
  if (!target || target.props.disabled) throw new Error(`Cannot press "${label}"`);
  await act(async () => { await target.props.onPress(); });
};
const type = (text: string) => act(async () => { renderer.root.findByType(TextInput).props.onChangeText(text); });
const chooseFromMenu = async (option: string) => {
  const [config, callback] = sheet.mock.calls.at(-1)!;
  expect(config.options).toContain(option);
  await act(async () => { callback(config.options.indexOf(option)); });
};
const confirm = async (text: string) => {
  const choice = alert.mock.calls.at(-1)![2].find((b: any) => b.text === text);
  await act(async () => { choice.onPress(); });
};

beforeEach(() => {
  jest.clearAllMocks();
  ['log', 'warn', 'error'].forEach(m => jest.spyOn(console, m as any).mockImplementation(() => {}));
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  sheet = jest.spyOn(ActionSheetIOS, 'showActionSheetWithOptions').mockImplementation(() => {});
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mockUserId = 'owner';
  settings = { addPermission: 'ADMIN', deletePermission: 'ADMINS_AUTHORS' };
  members = [person('owner', 'Olive', 'ADMIN'), person('adam', 'Adam', 'ADMIN'), person('mia', 'Mia', 'MEMBER')];

  api.get.mockReset().mockImplementation(async (url: string) => {
    if (url.startsWith('/api/v1/users/search')) {
      const term = new URLSearchParams(url.split('?')[1]).get('search');
      const users = [{ id: 'mia', name: 'Mia', handle: 'mia' }, { id: 'milo', name: 'Milo', handle: 'milo' }];
      return { data: { users: term ? users : [], pagination: { total: term ? 2 : 0 } } };
    }
    if (url.endsWith('/members/me')) {
      const mine = members.find(m => m.user.id === mockUserId)!;
      return { data: { ...mine.membership, userId: mockUserId, galleryId: 'g1' } };
    }
    if (url.endsWith('/members')) return { data: { members } };
    if (url.endsWith('/blocks')) return { data: { users: [] } };
    if (url === GALLERY) return { data: { id: 'g1', name: 'Trip', type: 'GROUP', ownerId: 'owner', ...settings } };
    if (url === GROUP) return { data: { id: 'c1', name: 'Family', ownerId: 'owner', ...settings } };
    throw new Error(`Unexpected GET ${url}`);
  });
  api.post.mockReset().mockImplementation(async (url: string, body: any) => {
    members = [...members, person(body.userId, 'Milo', 'MEMBER')];
    return { data: {} };
  });
  api.put.mockReset().mockImplementation(async (url: string, body: any) => {
    if (url.endsWith('/promote')) {
      members = members.map(m => (url.includes(`/${m.user.id}/`) ? person(m.user.id, m.user.name, 'ADMIN') : m));
      return { data: {} };
    }
    settings = { ...settings, ...body };
    return { data: { id: url === GALLERY ? 'g1' : 'c1', name: 'X', type: 'GROUP', ownerId: 'owner', ...settings } };
  });
  api.delete.mockReset().mockImplementation(async (url: string) => {
    members = members.filter(m => !url.endsWith(`/${m.user.id}`));
    return { data: {} };
  });
});
afterEach(async () => {
  await act(async () => { renderer?.unmount(); });
  client.clear();
});

describe.each([
  { kind: 'gallery', Members: GalleryMembersScreen, Add: AddGalleryMembersScreen, base: GALLERY, route: 'AddGalleryMembers', params: { galleryId: 'g1' }, owner: 'Owner' },
  { kind: 'group', Members: GroupMemberScreen, Add: AddGroupMembersScreen, base: GROUP, route: 'AddGroupMembers', params: { groupId: 'c1' }, owner: 'OWNER' },
])('$kind members', ({ kind, Members, Add, base, route, params, owner }) => {
  it.each([
    ['the owner', 'owner', 'ADMIN', true],
    ['an admin', 'adam', 'ADMIN', true],
    ['a member', 'mia', 'ADMIN', false],
    ['a member when anyone may add', 'mia', 'ANYONE', true],
  ])('offers "Add members" to %s: %#', async (_who, userId, addPermission, allowed) => {
    mockUserId = userId;
    settings.addPermission = addPermission;
    await render(<Members />);
    await waitFor(() => expect(screenText()).toContain('Olive'));
    expect(!!button('Add members')).toBe(allowed);
    if (allowed) {
      await press('Add members');
      expect(mockNavigate).toHaveBeenCalledWith(route, params);
    }
  });

  it('filters by name and labels the owner', async () => {
    await render(<Members />);
    await waitFor(() => expect(screenText()).toContain('Mia'));
    expect(screenText()).toContain(owner);
    const input = renderer.root.findByType(TextInput);
    await type('mi');
    expect(screenText()).toContain('Mia');
    expect(screenText()).not.toContain('Olive');
    // The same input is still mounted, so typing keeps the keyboard
    expect(renderer.root.findByType(TextInput)).toBe(input);
  });

  it('only lets admins manage others, never themselves or the owner', async () => {
    mockUserId = 'adam';
    await render(<Members />);
    await waitFor(() => expect(button('Options for Mia')).toBeDefined());
    expect(button('Options for Adam')).toBeUndefined();
    if (kind === 'group') {
      expect(button('Options for Olive')).toBeUndefined();
    } else {
      await press('Options for Olive');
      expect(sheet.mock.calls.at(-1)![0].options).toEqual(['Cancel', 'Report user', 'Block user']);
    }
  });

  it('gives ordinary members no management menu', async () => {
    mockUserId = 'mia';
    await render(<Members />);
    await waitFor(() => expect(screenText()).toContain('Adam'));
    if (kind === 'group') {
      expect(button('Options for Adam')).toBeUndefined();
    } else {
      await press('Options for Adam');
      expect(sheet.mock.calls.at(-1)![0].options).toEqual(['Cancel', 'Report user', 'Block user']);
    }
  });

  it('makes a member an admin after confirmation', async () => {
    await render(<Members />);
    await waitFor(() => expect(button('Options for Mia')).toBeDefined());
    await press('Options for Mia');
    await chooseFromMenu('Make admin');
    expect(api.put).not.toHaveBeenCalled();
    await confirm('Make Admin');
    await settle();
    expect(api.put).toHaveBeenCalledWith(`${base}/members/mia/promote`);

    await press('Options for Mia');
    expect(sheet.mock.calls.at(-1)![0].options).toEqual(
      ['Cancel', `Remove from ${kind}`, ...(kind === 'gallery' ? ['Report user', 'Block user'] : [])]);
  });

  it('removes a member after confirmation', async () => {
    await render(<Members />);
    await waitFor(() => expect(button('Options for Mia')).toBeDefined());
    await press('Options for Mia');
    await chooseFromMenu(`Remove from ${kind}`);
    expect(api.delete).not.toHaveBeenCalled();
    await confirm('Remove');
    await waitFor(() => expect(screenText()).not.toContain('Mia'));
    expect(api.delete).toHaveBeenCalledWith(`${base}/members/mia`);
  });

  it('restores the member and explains when removal is refused', async () => {
    api.delete.mockRejectedValue(refused('Not allowed'));
    await render(<Members />);
    await waitFor(() => expect(button('Options for Mia')).toBeDefined());
    await press('Options for Mia');
    await chooseFromMenu(`Remove from ${kind}`);
    await confirm('Remove');
    await waitFor(() => expect(alert).toHaveBeenLastCalledWith('Error', 'Not allowed'));
    await waitFor(() => expect(screenText()).toContain('Mia'));
  });

  it('searches users, marks existing members and adds a new one', async () => {
    await render(<Add />);
    await type('mi');
    await act(async () => { await renderer.root.findByType(TextInput).props.onSubmitEditing(); });
    await waitFor(() => expect(screenText()).toContain('Milo'));
    expect(api.get).toHaveBeenCalledWith('/api/v1/users/search?search=mi&limit=20');
    // Mia is a member already, so Milo has the only Add button
    expect(renderer.root.findAllByType(TouchableOpacity).filter(b => textOf(b) === 'Add')).toHaveLength(1);

    await press('Add');
    expect(api.post).toHaveBeenCalledWith(`${base}/members`, { userId: 'milo' });
    await waitFor(() => expect(button('Add')).toBeUndefined());
  });

  it('shows why the server refused to add someone, or that a search failed', async () => {
    api.post.mockRejectedValue(refused('You do not have permission'));
    await render(<Add />);
    await type('mi');
    const submit = () => act(async () => { await renderer.root.findByType(TextInput).props.onSubmitEditing(); });
    await submit();
    await waitFor(() => expect(button('Add')).toBeDefined());
    await press('Add');
    expect(alert).toHaveBeenLastCalledWith('Error', 'You do not have permission');

    api.get.mockRejectedValue(new Error('Network Error'));
    await type('zed');
    await submit();
    expect(alert).toHaveBeenLastCalledWith('Error', 'Could not search for users. Please try again.');
  });
});

describe.each([
  { name: 'gallery add', Screen: EditAddMembersPermissionScreen, url: GALLERY, pick: 'Anyone', data: { addPermission: 'ANYONE' } },
  { name: 'gallery delete', Screen: EditGalleryDeletePermissionScreen, url: GALLERY, pick: 'Admins Only', data: { deletePermission: 'ADMIN' } },
  { name: 'group add', Screen: EditAddPermissionScreen, url: GROUP, pick: 'Anyone', data: { addPermission: 'ANYONE' } },
  { name: 'group delete', Screen: EditGroupDeletePermissionScreen, url: GROUP, pick: 'Admins Only', data: { deletePermission: 'ADMIN' } },
])('$name permission', ({ Screen, url, pick, data }) => {
  const selected = () => textOf(renderer.root.findAllByType(TouchableOpacity).find(b => b.props.accessibilityState?.selected));

  it('shows the saved value, saves a new one to the right place and goes back', async () => {
    await render(<Screen />);
    await waitFor(() => expect(button(pick)).toBeDefined());
    expect(selected()).not.toContain(pick);
    expect(button('Save changes')!.props.disabled).toBe(true);
    await press(pick);
    expect(selected()).toContain(pick);
    await press('Save changes');
    expect(api.put).toHaveBeenCalledWith(url, data);
    expect(mockGoBack).toHaveBeenCalled();
  });

  it('stays open with an error when saving fails', async () => {
    api.put.mockRejectedValue(new Error('Network Error'));
    await render(<Screen />);
    await waitFor(() => expect(button(pick)).toBeDefined());
    await press(pick);
    await press('Save changes');
    expect(alert).toHaveBeenCalledWith('Error', 'Failed to update permission.');
    expect(mockGoBack).not.toHaveBeenCalled();
  });

  it('is read-only for an admin who is not the owner', async () => {
    mockUserId = 'adam';
    await render(<Screen />);
    await waitFor(() => expect(button(pick)).toBeDefined());
    expect(button(pick)!.props.disabled).toBe(true);
    expect(button('Save changes')).toBeUndefined();
  });
});

describe('gallery details', () => {
  it('links the owner to the permission screens and ownership transfer', async () => {
    await render(<GalleryDetailsScreen />);
    await waitFor(() => expect(screenText()).toContain('Admins & Authors'));
    await press('Who can add members?');
    await press('Who can delete photos?');
    await press('Transfer Ownership');
    expect(mockNavigate.mock.calls).toEqual([
      ['EditAddMembersPermission', { galleryId: 'g1' }],
      ['EditDeletePermission', { galleryId: 'g1' }],
      ['ChangeOwner', { galleryId: 'g1' }],
    ]);
  });

  it('shows others the values only', async () => {
    mockUserId = 'adam';
    await render(<GalleryDetailsScreen />);
    await waitFor(() => expect(screenText()).toContain('Admins & Authors'));
    expect(button('Who can add members?')!.props.disabled).toBe(true);
    expect(button('Who can delete photos?')!.props.disabled).toBe(true);
    expect(button('Transfer Ownership')).toBeUndefined();
  });
});

describe('navigators', () => {
  const routes = (stack: React.ReactElement<any>) => new Map<string, any>(
    React.Children.toArray(stack.props.children).map((s: any) => [s.props.name, s.props]));

  it('register every screen the member and permission links open', () => {
    const gallery = routes(GalleryStack());
    ['AddGalleryMembers', 'EditAddMembersPermission', 'EditDeletePermission', 'ChangeOwner']
      .forEach(name => expect(gallery.has(name)).toBe(true));
    const group = routes(GroupStack());
    expect(group.has('AddGroupMembers')).toBe(true);
    expect(group.get('EditDeletePermission').options.header().props.title).toBe('Delete Permission');
  });
});

describe('creating a gallery in a group', () => {
  const createGallery = async () => {
    await act(async () => { renderer.root.findAllByType(TextInput)[0]!.props.onChangeText('Trip'); });
    await press('Create Gallery');
  };
  const bulk = [`${GALLERY}/members/bulk`, { communityId: 'c1' }];
  beforeEach(() => {
    api.post.mockResolvedValue({ data: { gallery: { id: 'g1', name: 'Trip', type: 'GROUP', ownerId: 'owner', communityId: 'c1' } } });
  });

  it('adds all group members by default', async () => {
    await render(<CreateGalleryDetailsScreen />);
    await createGallery();
    expect(api.post).toHaveBeenCalledWith(...bulk);
    expect(mockNavigate).toHaveBeenCalledWith('ShareGallery', { galleryId: 'g1', fromCreateFlow: true });
  });

  it('adds nobody when switched off', async () => {
    await render(<CreateGalleryDetailsScreen />);
    await act(async () => { renderer.root.findByType(Switch).props.onValueChange(false); });
    await createGallery();
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(mockNavigate).toHaveBeenCalled();
  });

  it('still opens the new gallery when adding members fails', async () => {
    const created = await api.post();
    api.post.mockImplementation(async (url: string) => {
      if (url.endsWith('/bulk')) throw new Error('500');
      return created;
    });
    await render(<CreateGalleryDetailsScreen />);
    await createGallery();
    expect(alert).toHaveBeenCalledWith('Members not added', expect.any(String));
    expect(mockNavigate).toHaveBeenCalledWith('ShareGallery', { galleryId: 'g1', fromCreateFlow: true });
  });
});
