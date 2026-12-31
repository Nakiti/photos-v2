import React from 'react';
import { act, create } from 'react-test-renderer';
import { QueryClientProvider } from '@tanstack/react-query';
import { DatabaseProvider } from '@nozbe/watermelondb/react';

const mockKeychain = new Map<string, string>();
jest.mock('react-native-keychain', () => {
  const key = (o?: { service?: string }) => o?.service ?? 'default';
  return {
    getGenericPassword: jest.fn(async (o?: any) => (mockKeychain.has(key(o)) ? { password: mockKeychain.get(key(o)) } : false)),
    setGenericPassword: jest.fn(async (_u: string, p: string, o?: any) => { mockKeychain.set(key(o), p); }),
    resetGenericPassword: jest.fn(async (o?: any) => { mockKeychain.delete(key(o)); }),
  };
});
jest.mock('@sentry/react-native', () => ({ captureException: jest.fn() }));
jest.mock('@react-native-firebase/messaging', () => () => ({ getToken: async () => 't', deleteToken: async () => {} }));
jest.mock('../hooks/useDeepLinks', () => ({ navigateParsedLink: jest.fn() }));
jest.mock('../services/api/auth.service', () => ({
  login: jest.fn(async (id: string) => ({ user: { id }, token: `token-${id}`, refreshToken: 'r' })),
  logout: jest.fn(async () => {}),
}));
jest.mock('../services/api/userService', () => ({
  getMyProfile: jest.fn(),
  addDeviceToken: jest.fn(),
  removeDeviceToken: jest.fn(),
  deleteMyAccount: jest.fn(async () => {}),
}));

import { useAuth } from '../hooks/useAuth';
import { queryClient } from '../queryClient';
import { deleteMyAccount, getMyProfile } from '../services/api/userService';
import { socket } from '../services/socketClient';
import { useAuthStore } from '../stores/auth.store';
import { makeTestDatabase } from './testDatabase';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const profile = getMyProfile as jest.Mock;

const setup = async () => {
  const db = makeTestDatabase();
  let auth: any;
  const Probe = () => { auth = useAuth(); return null; };
  await act(async () => {
    create(
      <DatabaseProvider database={db}>
        <QueryClientProvider client={queryClient}><Probe /></QueryClientProvider>
      </DatabaseProvider>,
    );
  });
  const run = (fn: (a: any) => Promise<any>) => act(async () => { await fn(auth); });
  const login = (id: string) => {
    profile.mockResolvedValueOnce({ id, name: id, handle: id });
    return run(a => a.login(id));
  };
  const queuePhoto = () => db.write(() => db.get('photos').create((r: any) => { r.status = 'queued'; }));
  const photos = () => db.get('photos').query().fetchCount();
  return { run, login, queuePhoto, photos };
};

beforeEach(() => {
  jest.clearAllMocks();
  mockKeychain.clear();
  useAuthStore.getState().logout();
  (socket as any).active = false;
  ['log', 'warn', 'error'].forEach(m => jest.spyOn(console, m as any).mockImplementation(() => {}));
});

it('after a forced logout, keeps the queue for the same user and wipes it for another', async () => {
  const { login, queuePhoto, photos } = await setup();
  await login('u1');
  await queuePhoto();

  useAuthStore.getState().logout();
  await login('u1');
  expect(await photos()).toBe(1);

  useAuthStore.getState().logout();
  await login('u2');
  expect(await photos()).toBe(0);
  expect(useAuthStore.getState().user?.id).toBe('u2');
});

it('logging out erases local data', async () => {
  const { run, login, queuePhoto, photos } = await setup();
  await login('u1');
  await queuePhoto();
  await run(a => a.logout());
  expect(await photos()).toBe(0);
  expect(useAuthStore.getState().isAuthenticated).toBe(false);
});

it('deleting the account signs out and erases local data', async () => {
  const { run, login, queuePhoto, photos } = await setup();
  await login('u1');
  await queuePhoto();
  await run(a => a.deleteAccount('pw'));
  expect(deleteMyAccount).toHaveBeenCalledWith('pw');
  expect(await photos()).toBe(0);
  expect(mockKeychain.size).toBe(0);
  expect(socket.disconnect).toHaveBeenCalled();
  expect(useAuthStore.getState().isAuthenticated).toBe(false);
});

it('a failed account deletion keeps the session and local data', async () => {
  const { run, login, queuePhoto, photos } = await setup();
  await login('u1');
  await queuePhoto();
  (deleteMyAccount as jest.Mock).mockRejectedValueOnce(new Error('403'));
  await run(a => expect(a.deleteAccount('bad')).rejects.toThrow('403'));
  expect(await photos()).toBe(1);
  expect(mockKeychain.get('default')).toBe('token-u1');
  expect(useAuthStore.getState().isAuthenticated).toBe(true);
});

it('launching offline still starts the socket, so it connects when back online', async () => {
  const { run } = await setup();
  mockKeychain.set('default', 'stored-token');
  profile.mockRejectedValueOnce(new Error('Network Error'));
  await run(a => a.checkAuthStatus());
  expect(useAuthStore.getState().isAuthenticated).toBe(true);
  expect(socket.connect).toHaveBeenCalledTimes(1);
});
