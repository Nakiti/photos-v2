import messaging from '@react-native-firebase/messaging';

// Kept apart from pushNotifications.service so apiClient can import it without a cycle.

let discarding: Promise<void> = Promise.resolve();

/**
 * Invalidates this device's push token, so pushes sent to it stop arriving even
 * if the server still has it on record. Best-effort: never throws.
 */
export function discardPushToken(): Promise<void> {
  discarding = (async () => {
    try {
      await messaging().deleteToken();
    } catch {
      // Offline, or there was no token
    }
  })();
  return discarding;
}

/** Resolves once no deletion is in progress, so a new token can be requested safely. */
export const pushTokenDiscarded = (): Promise<void> => discarding;
