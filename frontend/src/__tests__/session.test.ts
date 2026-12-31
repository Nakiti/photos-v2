import axios from 'axios';
import messaging from '@react-native-firebase/messaging';

jest.mock('@sentry/react-native', () => ({ captureException: jest.fn() }));
jest.mock('react-native-keychain', () => {
  const store = new Map<string, string>();
  const key = (o?: { service?: string }) => o?.service ?? 'default';
  return {
    store,
    getGenericPassword: jest.fn(async (o?: any) => (store.has(key(o)) ? { password: store.get(key(o)) } : false)),
    setGenericPassword: jest.fn(async (_u: string, p: string, o?: any) => { store.set(key(o), p); }),
    resetGenericPassword: jest.fn(async (o?: any) => { store.delete(key(o)); }),
  };
});

import apiClient, { refreshSession } from '../services/apiClient';
import { installSocketAuthRecovery } from '../services/socketAuth';
import { socket } from '../services/socketClient';
import { useAuthStore } from '../stores/auth.store';
import { queryClient } from '../queryClient';

const keychain = jest.requireMock('react-native-keychain').store as Map<string, string>;
const mockSocket = socket as any;
const post = jest.spyOn(axios, 'post');
const auth = () => useAuthStore.getState();

installSocketAuthRecovery();
const listeners = Object.fromEntries(mockSocket.on.mock.calls);

const httpError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { response: { status } });

// Server stub: accepts only the 'new' token.
const adapter = jest.fn(async (config: any) => {
  const response = { data: 'ok', status: 200, statusText: '', headers: {}, config };
  if (config.headers.Authorization === 'Bearer new') return response;
  throw new axios.AxiosError('401', '401', config, null, { ...response, status: 401 });
});

beforeEach(() => {
  jest.clearAllMocks();
  post.mockReset();
  post.mockResolvedValue({ data: { token: 'new', refreshToken: 'refresh2' } });
  keychain.clear();
  keychain.set('focal_refresh_token', 'refresh1');
  mockSocket.connected = false;
  mockSocket.active = false;
  apiClient.defaults.adapter = adapter as any;
  apiClient.defaults.headers.common.Authorization = 'Bearer old';
  auth().logout();
  auth().setToken('old');
  queryClient.setQueryData(['cached'], 'private');
});

describe('token refresh', () => {
  it('updates the store the socket reads its token from, using one refresh for concurrent 401s', async () => {
    const responses = await Promise.all([apiClient.get('/a'), apiClient.get('/b')]);
    expect(responses.map(r => r.status)).toEqual([200, 200]);
    expect(post).toHaveBeenCalledTimes(1);
    expect(auth().token).toBe('new');
    expect(keychain.get('focal_refresh_token')).toBe('refresh2');
  });

  it.each([['offline', new Error('Network Error')], ['server error', httpError(503)]])(
    'keeps the user signed in when the refresh fails: %s', async (_name, error) => {
      post.mockRejectedValue(error);
      await expect(apiClient.get('/a')).rejects.toBe(error);
      expect(auth().isAuthenticated).toBe(true);
      expect(keychain.get('focal_refresh_token')).toBe('refresh1');
    });

  it('logs out and clears cached queries when the refresh token is refused', async () => {
    post.mockRejectedValue(httpError(401));
    await expect(apiClient.get('/a')).rejects.toBeDefined();
    expect(auth().isAuthenticated).toBe(false);
    expect(queryClient.getQueryData(['cached'])).toBeUndefined();
    expect(mockSocket.disconnect).toHaveBeenCalled();
    expect(keychain.size).toBe(0);
  });

  it('invalidates the push token on a forced logout, even if that fails', async () => {
    post.mockRejectedValue(httpError(401));
    (messaging().deleteToken as jest.Mock).mockRejectedValueOnce(new Error('offline'));
    await expect(apiClient.get('/a')).rejects.toBeDefined();
    expect(messaging().deleteToken).toHaveBeenCalledTimes(1);
    expect(auth().isAuthenticated).toBe(false);
  });

  it('does not restore a session that ended while refreshing', async () => {
    let finish: (v: any) => void = () => {};
    post.mockReturnValue(new Promise(r => { finish = r; }) as any);
    const refresh = refreshSession();
    await new Promise(r => setTimeout(r, 0));
    auth().logout();
    finish({ data: { token: 'new', refreshToken: 'refresh2' } });
    await expect(refresh).rejects.toThrow('Session ended');
    expect(auth().token).toBeNull();
  });

  it("does not retry one user's request with the next user's token", async () => {
    adapter.mockImplementationOnce(async (config: any) => {
      auth().logout();
      auth().setToken('new');
      apiClient.defaults.headers.common.Authorization = 'Bearer new';
      throw new axios.AxiosError('401', '401', config, null, { data: '', status: 401, statusText: '', headers: {}, config });
    });
    await expect(apiClient.post('/confirm')).rejects.toThrow('Session ended');
    expect(adapter).toHaveBeenCalledTimes(1);
    expect(post).not.toHaveBeenCalled();
  });
});

describe('socket handshake rejected', () => {
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { listeners.connect(); jest.useRealTimers(); });

  it('refreshes the token and reconnects', async () => {
    listeners.connect_error(new Error('Authentication error'));
    await jest.advanceTimersByTimeAsync(0);
    expect(auth().token).toBe('new');
    expect(mockSocket.connect).toHaveBeenCalledTimes(1);
  });

  it('backs off instead of looping when the server keeps rejecting', async () => {
    mockSocket.connect.mockImplementation(() => { listeners.connect_error(new Error('no')); return mockSocket; });
    listeners.connect_error(new Error('no'));
    await jest.advanceTimersByTimeAsync(60_000);
    mockSocket.connect.mockReset();
    // immediate, then after 5s, 10s, 20s (the next is at 75s)
    expect(post).toHaveBeenCalledTimes(4);
  });

  it('retries later when the refresh fails because the device is offline', async () => {
    post.mockRejectedValueOnce(new Error('Network Error'));
    listeners.connect_error(new Error('no'));
    await jest.advanceTimersByTimeAsync(0);
    expect(mockSocket.connect).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(5_000);
    expect(mockSocket.connect).toHaveBeenCalledTimes(1);
  });

  it('leaves network failures to socket.io, and stops after logout', async () => {
    mockSocket.active = true;
    listeners.connect_error(new Error('xhr poll error'));
    mockSocket.active = false;
    auth().logout();
    listeners.connect_error(new Error('no'));
    await jest.advanceTimersByTimeAsync(60_000);
    expect(post).not.toHaveBeenCalled();
    expect(mockSocket.connect).not.toHaveBeenCalled();
  });
});
