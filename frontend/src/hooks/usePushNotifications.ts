import { useEffect } from 'react';
import messaging from '@react-native-firebase/messaging';
import { useQueryClient } from '@tanstack/react-query';
import { handlePushTokenRefresh } from '../services/pushNotifications.service';

/** App-wide push listeners. Mount once. */
export const usePushNotifications = () => {
  const queryClient = useQueryClient();

  useEffect(() => messaging().onTokenRefresh(handlePushTokenRefresh), []);

  // A push that arrives while the app is open isn't displayed by the OS, but it
  // means there is a new in-app notification.
  useEffect(
    () => messaging().onMessage(async () => {
      await queryClient.invalidateQueries({ queryKey: ['notifications'] });
    }),
    [queryClient],
  );
};
