import { Database, Model, Q } from '@nozbe/watermelondb';
import Notification from '../../db/models/Notification';
import User from '../../db/models/User';
import { NotificationApi, GetNotificationsResponse } from '../api/notifications.service';

const applyRemote = (record: Notification, remote: NotificationApi) => {
  record.recipientId = remote.recipientId;
  record.actorId = remote.actorId;
  record.type = remote.type;
  record.referenceId = remote.referenceId ?? undefined;
  record.referenceType = remote.referenceType ?? undefined;
  record.data = remote.data ? JSON.stringify(remote.data) : undefined;
  record.isRead = remote.isRead;
  // Read-only on the model, so set the raw columns.
  (record as any)._raw.created_at = new Date(remote.createdAt).getTime();
  (record as any)._raw.updated_at = new Date(remote.updatedAt).getTime();
};

/**
 * Sync notifications from the server with the local WatermelonDB.
 * This syncs all notifications for the current user.
 */
export const syncNotifications = async (
  database: Database,
  remote: GetNotificationsResponse
) => {
  const notificationsCollection = database.collections.get<Notification>('notifications');
  const usersCollection = database.collections.get<User>('users');

  const remoteNotifications = remote.notifications;
  const remoteUserMap = new Map<string, NotificationApi['actor']>();
  
  // Collect all unique actor IDs
  for (const notification of remoteNotifications) {
    if (notification.actor) {
      remoteUserMap.set(notification.actor.id, notification.actor);
    }
  }
  const remoteUserIds = Array.from(remoteUserMap.keys());

  // Read and prepare inside the writer, so no other write can touch these records in between
  await database.write(async () => {
    // Fetch existing users
    const localUsers = await usersCollection
      .query(Q.where('id', Q.oneOf(remoteUserIds)))
      .fetch();
    const localUserMap = new Map(localUsers.map((u) => [u.id, u]));

    // Fetch existing notifications
    const notificationIds = remoteNotifications.map(n => n.id);
    const localNotifications = await notificationsCollection
      .query(Q.where('id', Q.oneOf(notificationIds)))
      .fetch();
    const localMap = new Map(localNotifications.map((n) => [n.id, n]));

    const operations: Model[] = [];

    // Sync users (actors)
    for (const [userId, remoteUser] of remoteUserMap.entries()) {
      const localUser = localUserMap.get(userId);
      if (localUser) {
        // Update existing user
        operations.push(
          localUser.prepareUpdate((record) => {
            record.name = remoteUser.name ?? record.name;
            record.avatarUrl = remoteUser.avatarUrl ?? record.avatarUrl;
            record.handle = remoteUser.handle ?? record.handle;
          })
        );
      } else {
        // Create new user
        operations.push(
          usersCollection.prepareCreate((record) => {
            record._raw.id = remoteUser.id;
            record.name = remoteUser.name ?? undefined;
            record.avatarUrl = remoteUser.avatarUrl ?? undefined;
            record.handle = remoteUser.handle;
          })
        );
      }
    }

    // Sync notifications
    for (const remoteNotification of remoteNotifications) {
      const local = localMap.get(remoteNotification.id);

      if (local) {
        // Update existing notification
        operations.push(
          // Also repairs rows saved by versions that lost these fields.
          local.prepareUpdate((record) => applyRemote(record, remoteNotification))
        );
      } else {
        // Create new notification
        operations.push(
          notificationsCollection.prepareCreate((record) => {
            record._raw.id = remoteNotification.id;
            applyRemote(record, remoteNotification);
          })
        );
      }
    }

    // Execute all operations in a batch
    await database.batch(...operations);
  });
};
