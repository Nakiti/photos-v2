import { useDatabase } from "@nozbe/watermelondb/react";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { Database } from "@nozbe/watermelondb";
import ImageResizer from 'react-native-image-resizer';
import RNFS from 'react-native-fs';
import { v4 as uuid } from "uuid"
import Photo from "../db/models/Photo";
import PhotoTag from "../db/models/PhotoTag";
import { prepareLocalAttempt } from "../services/rateLimit.service";
import {
  IMAGE_FORMAT,
  THUMB_IMAGE_QUALITY,
  THUMB_IMAGE_WIDTH,
  UploadQueue,
} from "../services/uploadQueue.service";
import { useAuthStore } from "../stores/auth.store";
import { useAuth } from "./useAuth";

// Copying and resizing full-size photos is memory-heavy, so large selections
// are worked through a few at a time.
const IMPORT_CONCURRENCY = 3;

type ImportedPhoto = { path: string; localUri: string; thumbnailUri: string };

/**
 * Copies a picked or captured file to Documents so it survives restarts and
 * cache eviction, and makes a thumbnail to show until the upload completes.
 */
const importPhoto = async (sourceUri: string): Promise<ImportedPhoto> => {
  const path = `${RNFS.DocumentDirectoryPath}/photo_${uuid()}.jpg`;
  const localUri = `file://${path}`;
  try {
    await RNFS.copyFile(sourceUri.replace(/^file:\/\//, ''), path);
    const thumbnail = await ImageResizer.createResizedImage(
      localUri, THUMB_IMAGE_WIDTH, THUMB_IMAGE_WIDTH, IMAGE_FORMAT, THUMB_IMAGE_QUALITY, 0, undefined
    );
    return { path, localUri, thumbnailUri: thumbnail?.uri ?? localUri };
  } catch (error) {
    RNFS.unlink(path).catch(() => {});
    throw error;
  }
};

/**
 * Imports files and queues them for upload in one database batch. Files that
 * can't be imported are counted in `failed`; it only throws if none could be.
 */
const queuePhotos = async (
  database: Database,
  { galleryId, userId, sourceUris, tagIds }:
    { galleryId: string; userId: string; sourceUris: string[]; tagIds: string[] },
): Promise<{ count: number; failed: number }> => {
  const imported: (ImportedPhoto | null)[] = sourceUris.map(() => null);
  let lastError: unknown;
  let next = 0;
  const importNext = async () => {
    while (next < sourceUris.length) {
      const index = next++;
      try {
        imported[index] = await importPhoto(sourceUris[index]);
      } catch (error) {
        console.error('Failed to import photo:', error);
        lastError = error;
      }
    }
  };
  await Promise.all(Array.from({ length: IMPORT_CONCURRENCY }, importNext));

  const ready = imported.filter((photo): photo is ImportedPhoto => photo !== null);
  if (ready.length === 0) throw lastError;

  try {
    await database.write(async () => {
      const operations = ready.flatMap(({ localUri, thumbnailUri }) => {
        const temporaryId = uuid();
        return [
          database.collections.get<Photo>('photos').prepareCreate(record => {
            record._raw.id = temporaryId;
            record.galleryId = galleryId;
            record.uploaderId = userId;
            record.localUri = localUri;
            record.localThumbnailUri = thumbnailUri;
            record.status = 'queued';
            (record as any)._raw.created_at = Date.now();
          }),
          ...tagIds.map(tagId =>
            database.collections.get<PhotoTag>('photo_tags').prepareCreate(record => {
              record.photoId = temporaryId;
              record.tagId = tagId;
            })
          ),
          prepareLocalAttempt(database, galleryId, userId, temporaryId),
        ];
      });
      await database.batch(...operations);
    });
  } catch (error) {
    ready.forEach(({ path }) => { RNFS.unlink(path).catch(() => {}); });
    throw error;
  }
  return { count: ready.length, failed: sourceUris.length - ready.length };
};

/** Queues a single photo for upload and shows it in the gallery immediately. */
export const useCreateOptimisticPhoto = () => {
  const database = useDatabase();
  const { user } = useAuth();

  return useMutation({
    mutationFn: async ({ galleryId, localUri, tagIds }: { galleryId: string; localUri: string; tagIds: string[] }) => {
      if (!user) throw new Error('User not authenticated');
      await queuePhotos(database, { galleryId, userId: user.id, sourceUris: [localUri], tagIds });
    },
    onError: (error) => {
      console.error("Failed to create optimistic photo record:", error);
    },
  });
};

/**
 * Queues several photos for upload. Resolves with how many were queued and how
 * many files couldn't be read, so the caller can tell the user.
 */
export const useCreateOptimisticPhotos = () => {
  const database = useDatabase();
  const { user } = useAuth();

  return useMutation({
    mutationFn: async ({ galleryId, localUris, tagIds }: { galleryId: string; localUris: string[]; tagIds: string[] }) => {
      if (!user) throw new Error('User not authenticated');
      if (localUris.length === 0) return { count: 0, failed: 0 };
      return queuePhotos(database, { galleryId, userId: user.id, sourceUris: localUris, tagIds });
    },
    onError: (error) => {
      console.error("Failed to create optimistic photos:", error);
    },
  });
};

/**
 * Runs the upload queue for the signed-in user.
 * Mount once, in a component that lives as long as the app (App.tsx).
 */
export const usePhotoUploadQueue = () => {
  const database = useDatabase();
  const userId = useAuthStore(state => (state.isAuthenticated ? state.user?.id ?? null : null));
  const queue = useMemo(() => new UploadQueue(database), [database]);

  useEffect(() => {
    queue.start();
    return () => queue.stop();
  }, [queue]);

  useEffect(() => {
    queue.setUser(userId);
  }, [queue, userId]);
};
