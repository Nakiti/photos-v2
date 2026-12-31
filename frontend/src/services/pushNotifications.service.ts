import { PermissionsAndroid, Platform } from 'react-native';
import messaging from '@react-native-firebase/messaging';
import { addDeviceToken, removeDeviceToken } from './api/userService';
import { getPreferences } from './preferences.service';
import { discardPushToken, pushTokenDiscarded } from './pushToken';
import { useAuthStore } from '../stores/auth.store';

async function requestPushPermission(): Promise<boolean> {
  // messaging().requestPermission() doesn't show the Android 13+ prompt.
  if (Platform.OS === 'android' && Number(Platform.Version) >= 33) {
    const result = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
    return result === PermissionsAndroid.RESULTS.GRANTED;
  }
  const authStatus = await messaging().requestPermission();
  return (
    authStatus === messaging.AuthorizationStatus.AUTHORIZED ||
    authStatus === messaging.AuthorizationStatus.PROVISIONAL
  );
}

/**
 * Registers this device for pushes to the signed-in user, unless notifications
 * are paused. The pause is a device setting: it stays on when another user signs in.
 */
export async function registerPushToken() {
  try {
    const { pauseNotifications } = await getPreferences();
    if (pauseNotifications) {
      // Older versions registered again on every launch, so a token may still be live.
      await discardPushToken();
      return;
    }
    if (!(await requestPushPermission())) return;

    await pushTokenDiscarded();
    const token = await messaging().getToken();
    await addDeviceToken({
      token,
      platform: Platform.OS as 'ios' | 'android',
    });
  } catch {
    // Push registration is best-effort — never block the auth flow
  }
}

/** Sends a token that Firebase replaced to the server, if this device should get pushes. */
export async function handlePushTokenRefresh(token: string) {
  try {
    const { pauseNotifications } = await getPreferences();
    if (pauseNotifications || !useAuthStore.getState().isAuthenticated) return;
    await addDeviceToken({ token, platform: Platform.OS as 'ios' | 'android' });
  } catch {
    // Best-effort: the next launch registers again
  }
}

/** Stops pushes to this device. Call while still signed in. */
export async function unregisterPushToken() {
  try {
    await removeDeviceToken(await messaging().getToken());
  } catch {
    // Best-effort: discarding the token below also stops pushes
  }
  await discardPushToken();
}
