import type { NotificationApi } from '../../services/api/notifications.service';

type NotificationData = NonNullable<NotificationApi['data']>;

export type NotificationTarget =
  | { screen: 'Gallery'; params: { galleryId: string } }
  | { screen: 'SingleImage'; params: { galleryId: string; initialPhotoId: string } };

/** Accepts a Date too: that is what WatermelonDB's @date fields return at runtime. */
export const formatTimestamp = (timestamp: number | Date): string => {
  const diff = Date.now() - new Date(timestamp).getTime();
  const minutes = Math.floor(diff / 60_000);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);

  if (days > 0) return `${days}d`;
  if (hours > 0) return `${hours}h`;
  if (minutes > 0) return `${minutes}m`;
  return 'now';
};

export const parseNotificationData = (data?: string | null): NotificationData => {
  try {
    const parsed = data ? JSON.parse(data) : null;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
};

/** The screen in the Gallery stack that a notification refers to, or null if there is none. */
export const getNotificationTarget = (notification: {
  referenceType?: string | null;
  referenceId?: string | null;
  data?: string | null;
}): NotificationTarget | null => {
  const { referenceId } = notification;
  // The backend writes both 'photo' and 'Gallery'.
  const referenceType = notification.referenceType?.toLowerCase();
  const galleryId = parseNotificationData(notification.data).galleryId;

  if (referenceType === 'photo' && referenceId && galleryId) {
    return { screen: 'SingleImage', params: { galleryId, initialPhotoId: referenceId } };
  }
  if (referenceType === 'gallery' && referenceId) {
    return { screen: 'Gallery', params: { galleryId: referenceId } };
  }
  return galleryId ? { screen: 'Gallery', params: { galleryId } } : null;
};
