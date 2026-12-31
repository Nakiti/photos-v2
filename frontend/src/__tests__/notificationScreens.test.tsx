import React from 'react';
import { Text, TouchableOpacity } from 'react-native';
import RNFS from 'react-native-fs';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DatabaseProvider } from '@nozbe/watermelondb/react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

const mockNavigate = jest.fn();
jest.mock('@react-navigation/native', () => ({ useNavigation: () => ({ navigate: mockNavigate }) }));
jest.mock('react-native-vector-icons/Ionicons', () => 'Icon');
jest.mock('react-native-fast-image', () => 'FastImage');
jest.mock('../hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
jest.mock('../hooks/useUser', () => ({ useUser: () => ({ user: null }) }));
jest.mock('../services/api/notifications.service', () => ({
  getNotifications: jest.fn(), markNotificationAsRead: jest.fn(), markAllNotificationsAsRead: jest.fn(),
}));
jest.mock('../services/api/memberships.service', () => ({ getMyMembership: jest.fn(), updateMyMembership: jest.fn() }));

import * as api from '../services/api/notifications.service';
import { getMyMembership, updateMyMembership } from '../services/api/memberships.service';
import { setPreference } from '../services/preferences.service';
import { useMyMembership, useUpdateMyMembership } from '../hooks/useMembershipData';
import GalleriesListHeader from '../features/galleries/components/GalleriesListHeader';
import NotificationHubScreen from '../features/galleries/screens/NotificationHubScreen';
import ProfileScreen from '../features/profile/screens/ProfileScreen';
import { makeTestDatabase } from './testDatabase';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let renderer: ReactTestRenderer;
let client: QueryClient;
let server: any[];

// Renders load most of React Native on first use, which is slow on a busy machine.
jest.setTimeout(60_000);
const waitFor = async (check: () => unknown) => {
  const deadline = Date.now() + 15_000;
  for (;;) {
    await act(async () => { await new Promise<void>(r => setTimeout(() => r(), 5)); });
    try { await check(); return; } catch (error) { if (Date.now() > deadline) throw error; }
  }
};
const render = async (db: any, element: React.ReactElement) => {
  await act(async () => {
    renderer = create(
      <DatabaseProvider database={db}><QueryClientProvider client={client}>{element}</QueryClientProvider></DatabaseProvider>,
    );
  });
};
const textOf = (node: any): string =>
  typeof node === 'string' ? node : (node?.children ?? []).map(textOf).join('');
const screenText = () => renderer.root.findAllByType(Text).map(textOf).join('|');
const press = async (label: string) => {
  const button = renderer.root.findAllByType(TouchableOpacity).find(b => textOf(b).includes(label));
  await act(async () => { button!.props.onPress(); });
};
const notification = (id: string, extra: object) => ({
  id, recipientId: 'me', actorId: 'alice', type: 'LIKE', referenceId: 'p1', referenceType: 'photo',
  data: { galleryId: 'g1' }, isRead: false, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  actor: { id: 'alice', name: 'Alice', handle: 'alice', avatarUrl: null }, ...extra,
});

beforeEach(() => {
  jest.clearAllMocks();
  ['log', 'warn', 'error'].forEach(m => jest.spyOn(console, m as any).mockImplementation(() => {}));
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  server = [
    notification('n1', {}),
    notification('n2', { type: 'SYSTEM', referenceId: 'g2', referenceType: 'Gallery', data: { previewText: '3 new photos' } }),
  ];
  (api.getNotifications as jest.Mock).mockImplementation(async () => ({ notifications: server, pagination: {} }));
  (api.markNotificationAsRead as jest.Mock).mockImplementation(async (id: string) => {
    server = server.map(n => (n.id === id ? { ...n, isRead: true } : n));
  });
  (api.markAllNotificationsAsRead as jest.Mock).mockImplementation(async () => {
    server = server.map(n => ({ ...n, isRead: true }));
  });
});
afterEach(async () => {
  await act(async () => { renderer.unmount(); });
  client.clear();
});

describe('notification hub', () => {
  it('lists synced notifications; tapping one marks it read and opens its gallery', async () => {
    const db = makeTestDatabase();
    await render(db, <NotificationHubScreen />);
    await waitFor(() => expect(screenText()).toContain('Alice liked your photo.'));

    await press('3 new photos');
    expect(mockNavigate).toHaveBeenCalledWith('Gallery', { screen: 'Gallery', params: { galleryId: 'g2' } });
    await waitFor(async () => expect((await db.get<any>('notifications').find('n2')).isRead).toBe(true));
    expect(api.markNotificationAsRead).toHaveBeenCalledWith('n2');
  });

  it('opens a liked photo, or its gallery when the photo is not on this device', async () => {
    const db = makeTestDatabase();
    await render(db, <NotificationHubScreen />);
    await waitFor(() => expect(screenText()).toContain('liked your photo'));
    await press('liked your photo');
    await waitFor(() => expect(mockNavigate).toHaveBeenLastCalledWith(
      'Gallery', { screen: 'Gallery', params: { galleryId: 'g1' } }));

    await act(() => db.write(() => db.get<any>('photos').create(r => { r._raw.id = 'p1'; r.galleryId = 'g1'; })));
    await press('liked your photo');
    await waitFor(() => expect(mockNavigate).toHaveBeenLastCalledWith(
      'Gallery', { screen: 'SingleImage', params: { galleryId: 'g1', initialPhotoId: 'p1' } }));
  });

  it('marks everything as read', async () => {
    const db = makeTestDatabase();
    await render(db, <NotificationHubScreen />);
    await waitFor(() => expect(screenText()).toContain('Mark all as read'));
    await press('Mark all as read');
    await waitFor(() => expect(screenText()).not.toContain('Mark all as read'));
    expect(screenText()).toContain('Earlier');
    expect((await db.get<any>('notifications').query().fetch()).every(n => n.isRead)).toBe(true);
  });
});

it('the bell shows the unread count and opens the hub', async () => {
  const db = makeTestDatabase();
  await render(db, <GalleriesListHeader />);
  const bell = () => renderer.root.findAllByType(TouchableOpacity)[0].props;
  await waitFor(() => expect(bell().accessibilityLabel).toBe('Notifications, 2 unread'));
  bell().onPress();
  expect(mockNavigate).toHaveBeenCalledWith('Notifications');

  await act(() => db.write(async () => {
    for (const n of await db.get<any>('notifications').query().fetch()) await n.update((r: any) => { r.isRead = true; });
  }));
  await waitFor(() => expect(bell().accessibilityLabel).toBe('Notifications'));
});

it('the profile shows the real preferences and follows changes', async () => {
  (RNFS.readFile as jest.Mock).mockResolvedValue(JSON.stringify({ pauseNotifications: true, uploadQuality: 'original' }));
  await render(makeTestDatabase(), <ProfileScreen />);
  await waitFor(() => expect(screenText()).toContain('Paused'));
  expect(screenText()).toContain('Original');
  await act(() => setPreference('pauseNotifications', false));
  expect(screenText()).toContain('|On|');
});

describe('muting a gallery', () => {
  it('shows a change to the local row while the server is unreachable', async () => {
    (getMyMembership as jest.Mock).mockRejectedValue(new Error('Network Error'));
    const db = makeTestDatabase();
    await db.write(() => db.get<any>('memberships').create(r => {
      r._raw.id = 'm1'; r.galleryId = 'g1'; r.userId = 'me'; r.role = 'MEMBER'; r.isMuted = false;
    }));
    await render(db, <Probe />);
    await waitFor(() => expect(current.muted).toBe(false));
    await act(() => db.write(async () => {
      await (await db.get<any>('memberships').find('m1')).update((r: any) => { r.isMuted = true; });
    }));
    await waitFor(() => expect(current.muted).toBe(true));
  });

  let current: any;
  const Probe = () => {
    current = { muted: useMyMembership('g1').data?.isMuted, update: useUpdateMyMembership() };
    return null;
  };
  const setup = async () => {
    let isMuted = false;
    (getMyMembership as jest.Mock).mockImplementation(async () =>
      ({ id: 'm1', userId: 'me', galleryId: 'g1', role: 'MEMBER', joinedAt: '2024-01-01', isMuted }));
    (updateMyMembership as jest.Mock).mockImplementation(async (_id, data) => { isMuted = data.isMuted; });
    const db = makeTestDatabase();
    await render(db, <Probe />);
    await waitFor(() => { expect(current.muted).toBe(false); expect(client.isFetching()).toBe(0); });
    return async () => (await db.get<any>('memberships').find('m1')).isMuted;
  };

  it('is remembered in the cache and the local row', async () => {
    const localMuted = await setup();
    await act(async () => { await current.update.mutateAsync({ galleryId: 'g1', isMuted: true }); });
    expect(current.muted).toBe(true);
    expect(await localMuted()).toBe(true);
    await waitFor(() => expect(getMyMembership).toHaveBeenCalledTimes(2));
    expect(current.muted).toBe(true);
  });

  it('is undone when the server refuses', async () => {
    const localMuted = await setup();
    (updateMyMembership as jest.Mock).mockRejectedValue(new Error('500'));
    await act(async () => { await current.update.mutateAsync({ galleryId: 'g1', isMuted: true }).catch(() => {}); });
    await waitFor(() => expect(current.muted).toBe(false));
    expect(await localMuted()).toBe(false);
  });
});
