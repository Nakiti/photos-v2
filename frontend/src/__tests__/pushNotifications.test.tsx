import React from 'react';
import { PermissionsAndroid, Platform } from 'react-native';
import RNFS from 'react-native-fs';
import messaging from '@react-native-firebase/messaging';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

jest.mock('../services/api/userService', () => ({ addDeviceToken: jest.fn(), removeDeviceToken: jest.fn() }));

import { addDeviceToken, removeDeviceToken } from '../services/api/userService';
import { handlePushTokenRefresh, registerPushToken, unregisterPushToken } from '../services/pushNotifications.service';
import { discardPushToken } from '../services/pushToken';
import { usePushNotifications } from '../hooks/usePushNotifications';
import { useAuthStore } from '../stores/auth.store';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const fcm = messaging() as any;
const setPaused = (pauseNotifications: boolean) =>
  (RNFS.readFile as jest.Mock).mockResolvedValue(JSON.stringify({ pauseNotifications }));

beforeEach(() => {
  jest.clearAllMocks();
  setPaused(false);
  useAuthStore.getState().setToken('session');
});
afterEach(() => { jest.restoreAllMocks(); });

describe('registerPushToken', () => {
  it('registers this device', async () => {
    await registerPushToken();
    expect(addDeviceToken).toHaveBeenCalledWith({ token: 'fcm-token', platform: 'ios' });
  });

  it('stays paused, and kills any token that is still live', async () => {
    setPaused(true);
    await registerPushToken();
    expect(addDeviceToken).not.toHaveBeenCalled();
    expect(fcm.requestPermission).not.toHaveBeenCalled();
    expect(fcm.deleteToken).toHaveBeenCalled();
  });

  it('waits for a deletion in progress, so it never registers the token being deleted', async () => {
    let finish = () => {};
    fcm.deleteToken.mockReturnValueOnce(new Promise<void>(r => { finish = r; }));
    discardPushToken();
    const registering = registerPushToken();
    await new Promise<void>(r => setTimeout(() => r(), 5));
    expect(fcm.getToken).not.toHaveBeenCalled();
    finish();
    await registering;
    expect(addDeviceToken).toHaveBeenCalledTimes(1);
  });

  describe('on Android', () => {
    const onAndroid = (version: number, answer: string) => {
      jest.replaceProperty(Platform, 'OS', 'android' as any);
      jest.spyOn(Platform, 'Version', 'get').mockReturnValue(version as any);
      return jest.spyOn(PermissionsAndroid, 'request').mockResolvedValue(answer as any);
    };

    it('asks for POST_NOTIFICATIONS on 13+', async () => {
      const request = onAndroid(33, 'granted');
      await registerPushToken();
      expect(request).toHaveBeenCalledWith('android.permission.POST_NOTIFICATIONS');
      expect(addDeviceToken).toHaveBeenCalledWith({ token: 'fcm-token', platform: 'android' });
    });

    it('does not register when the user declines', async () => {
      onAndroid(34, 'denied');
      await registerPushToken();
      expect(addDeviceToken).not.toHaveBeenCalled();
    });

    it('does not ask before 13', async () => {
      const request = onAndroid(32, 'denied');
      await registerPushToken();
      expect(request).not.toHaveBeenCalled();
      expect(addDeviceToken).toHaveBeenCalled();
    });
  });
});

it('invalidates the token even if the server could not be told', async () => {
  (removeDeviceToken as jest.Mock).mockRejectedValueOnce(new Error('Network Error'));
  await unregisterPushToken();
  expect(fcm.deleteToken).toHaveBeenCalled();
});

describe('handlePushTokenRefresh', () => {
  it('registers the new token while signed in', async () => {
    await handlePushTokenRefresh('new');
    expect(addDeviceToken).toHaveBeenCalledWith({ token: 'new', platform: 'ios' });
  });

  it('ignores it when paused or signed out', async () => {
    setPaused(true);
    await handlePushTokenRefresh('new');
    setPaused(false);
    useAuthStore.getState().logout();
    await handlePushTokenRefresh('new');
    expect(addDeviceToken).not.toHaveBeenCalled();
  });
});

it('refetches notifications when a push arrives in the foreground', async () => {
  const client = new QueryClient();
  const invalidate = jest.spyOn(client, 'invalidateQueries');
  const Probe = () => { usePushNotifications(); return null; };
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(<QueryClientProvider client={client}><Probe /></QueryClientProvider>);
  });
  expect(fcm.onTokenRefresh).toHaveBeenCalledWith(handlePushTokenRefresh);
  await act(() => fcm.onMessage.mock.calls[0][0]({}));
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['notifications'] });
  await act(async () => { renderer.unmount(); });
});
