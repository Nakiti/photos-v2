import axios, { type AxiosError, type InternalAxiosRequestConfig } from "axios";
import * as Sentry from '@sentry/react-native';
import * as Keychain from 'react-native-keychain';
import { useAuthStore } from '../stores/auth.store';
import { socket } from './socketClient';
import { queryClient } from '../queryClient';
import { discardPushToken } from './pushToken';

const API_URL = 'http://localhost:4000/';

const apiClient = axios.create({
  baseURL: API_URL,
  withCredentials: true,
});

type SessionRequestConfig = InternalAxiosRequestConfig & { _retry?: boolean; _sessionEpoch?: number };

const currentEpoch = () => useAuthStore.getState().sessionEpoch;

// Shared by every caller that needs a new token while a refresh is in flight.
let refreshInFlight: Promise<string> | null = null;

async function doLogout() {
  // End the session first so nothing still in flight can act on it.
  useAuthStore.getState().logout();
  delete apiClient.defaults.headers.common['Authorization'];
  // Disconnect even when not connected: it also stops pending reconnect attempts.
  socket.disconnect();
  // There is no valid session left to remove the token from the server with, so
  // invalidate it instead. Not awaited: it can be slow and must not hold up the logout.
  discardPushToken();
  // Local rows are kept: they may include unsent photos. They are wiped at the
  // next login if a different user signs in (see claimLocalData).
  queryClient.clear();
  await Promise.all([
    Keychain.resetGenericPassword(),
    Keychain.resetGenericPassword({ service: 'focal_user_id' }),
    Keychain.resetGenericPassword({ service: 'focal_refresh_token' }),
  ]).catch(() => {});
}

function assertSameSession(epoch: number) {
  if (currentEpoch() !== epoch) throw new axios.CanceledError('Session ended');
}

async function requestNewToken(epoch: number): Promise<string> {
  const refreshCreds = await Keychain.getGenericPassword({ service: 'focal_refresh_token' });
  assertSameSession(epoch);
  if (!refreshCreds) {
    await doLogout();
    throw new Error('no_refresh_token');
  }

  let data: { token: string; refreshToken: string };
  try {
    // Use a plain axios call (not apiClient) to avoid the interceptor catching a 401 here
    ({ data } = await axios.post(`${API_URL}api/v1/auth/refresh`, {
      refreshToken: refreshCreds.password,
    }));
  } catch (error) {
    assertSameSession(epoch);
    // Only a refused token ends the session. Being offline or a server error doesn't.
    const status = (error as AxiosError).response?.status;
    if (status === 400 || status === 401) await doLogout();
    throw error;
  }
  assertSameSession(epoch);

  apiClient.defaults.headers.common['Authorization'] = `Bearer ${data.token}`;
  useAuthStore.getState().setToken(data.token);
  // Save the refresh token first: the old one has already been used up.
  await Keychain.setGenericPassword('refresh', data.refreshToken, { service: 'focal_refresh_token' });
  await Keychain.setGenericPassword('userToken', data.token);
  return data.token;
}

/**
 * Exchanges the stored refresh token for a new access token. Concurrent callers
 * share one request. Logs the user out only if the server refuses the token.
 */
export function refreshSession(): Promise<string> {
  if (!refreshInFlight) {
    const attempt = requestNewToken(currentEpoch()).finally(() => {
      if (refreshInFlight === attempt) refreshInFlight = null;
    });
    refreshInFlight = attempt;
  }
  return refreshInFlight;
}

apiClient.interceptors.request.use((config: SessionRequestConfig) => {
  config._sessionEpoch ??= currentEpoch();
  return config;
});

// True when the session that sent this request has ended. Its result must not be
// stored, and it must not be retried with another user's token.
const isFromEndedSession = (config?: SessionRequestConfig) =>
  config?._sessionEpoch !== undefined &&
  config._sessionEpoch !== currentEpoch() &&
  !config.url?.includes('/auth/');

apiClient.interceptors.response.use(
  response => {
    if (isFromEndedSession(response.config)) throw new axios.CanceledError('Session ended');
    return response;
  },
  async (error) => {
    const original: SessionRequestConfig | undefined = error.config;

    if (isFromEndedSession(original)) throw new axios.CanceledError('Session ended');

    if (!original || error.response?.status !== 401 || original._retry) {
      // Report server-side failures and network errors; skip expected 4xx
      // client errors (validation, auth) to keep Sentry signal clean.
      const status = error.response?.status;
      if (!axios.isCancel(error) && (!status || status >= 500)) {
        Sentry.captureException(error);
      }
      return Promise.reject(error);
    }

    // Don't try to refresh on the refresh endpoint itself — that would loop forever
    if (original.url?.includes('/auth/refresh') || original.url?.includes('/auth/login')) {
      await doLogout();
      return Promise.reject(error);
    }

    original._retry = true;
    const token = await refreshSession();
    original.headers['Authorization'] = `Bearer ${token}`;
    return apiClient(original);
  },
);

export default apiClient;
