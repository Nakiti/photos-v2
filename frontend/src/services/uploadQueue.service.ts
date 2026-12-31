import { Database, Q } from '@nozbe/watermelondb';
import NetInfo, { type NetInfoState } from '@react-native-community/netinfo';
import ImageResizer from 'react-native-image-resizer';
import RNFS from 'react-native-fs';
import Gallery from '../db/models/Gallery';
import Photo from '../db/models/Photo';
import PhotoTag from '../db/models/PhotoTag';
import { uploadPhotoFlow } from './api/photos.service';
import { discardUnsyncedPhoto } from './localPhoto.service';
import { getPreferences, subscribePreferences } from './preferences.service';
import {
  DEFAULT_UPLOAD_LIMIT,
  UPLOAD_WINDOW_MS,
  cleanupOldAttempts,
  confirmAttemptForPhoto,
  getConfirmedUploadTimes,
  rejectAttemptForPhoto,
} from './rateLimit.service';
import { updateOptimisticPhoto } from './sync/photos.sync';

export const UPLOAD_CONCURRENCY = 3;
export const THUMB_IMAGE_WIDTH = 400;
export const THUMB_IMAGE_QUALITY = 80;
export const IMAGE_FORMAT = 'JPEG';
const FULL_IMAGE_WIDTH = 1920;
const FULL_IMAGE_QUALITY = 90;

const BASE_BACKOFF_MS = 2_000;
const MAX_BACKOFF_MS = 5 * 60_000;
// Re-evaluate at least this often while something is waiting, so a device clock
// change can't leave a long timer pointing at the wrong moment.
const MAX_TIMER_MS = 15 * 60_000;
// For failures that a retry might fix but that shouldn't be retried forever.
const MAX_CAPPED_ATTEMPTS = 3;

export const WAITING_STATUSES = ['queued', 'upload_failed', 'sync_pending'];
// Responses that will not change if the same photo is sent again.
const PERMANENT_HTTP_STATUSES = [400, 403, 404, 410, 413];

// Codes the server returns from presign and confirm where the status alone isn't enough.
const INVALID_UPLOAD_KEY = 'INVALID_UPLOAD_KEY'; // key from before a deploy: a new presign fixes it
const UPLOAD_CONFLICT = 'UPLOAD_CONFLICT';
const PHOTO_DELETED = 'PHOTO_DELETED'; // uploaded earlier, then deleted by the user

/** 'unknown' could be cellular, so it needs the same permission. */
export const mayBeCellular = (networkType: string) =>
  networkType === 'cellular' || networkType === 'unknown';

class MissingFileError extends Error {}
class ResizeError extends Error {}
class SessionChangedError extends Error {}

const stripScheme = (uri: string) => uri.replace(/^file:\/\//, '');

/**
 * Finds a queued photo's file. iOS can move the app container on update, which
 * invalidates stored absolute paths, so look in the current Documents directory
 * by file name first. Returns null when the file is gone.
 */
export async function resolveStoredFile(storedUri?: string | null): Promise<string | null> {
  if (!storedUri) return null;
  const storedPath = stripScheme(storedUri);
  const currentPath = `${RNFS.DocumentDirectoryPath}/${storedPath.split('/').pop()}`;
  if (await RNFS.exists(currentPath)) return `file://${currentPath}`;
  if (storedPath !== currentPath && (await RNFS.exists(storedPath))) return `file://${storedPath}`;
  return null;
}

// Rows being uploaded by this process. Kept per database rather than per queue
// so a remounted queue doesn't mistake a live upload for an abandoned one.
const inFlightByDatabase = new WeakMap<Database, Map<string, string>>();

/**
 * Uploads waiting photos for the signed-in user.
 *
 * The queue drives itself: it looks for work when a photo is added, when an
 * upload settles, when the network, cellular preference or user changes, and
 * when the earliest retry falls due.
 */
export class UploadQueue {
  // photo ID -> gallery ID
  private readonly inFlight: Map<string, string>;
  private readonly failures = new Map<string, number>();
  // `${reason}:${photo ID}` -> attempts that failed for that reason
  private readonly cappedFailures = new Map<string, number>();
  private readonly notBefore = new Map<string, number>();
  private readonly galleryBlockedUntil = new Map<string, number>();
  private pausedUntil = 0;

  private userId: string | null = null;
  private pendingUserId: string | null = null;
  private network: { type: string; connected: boolean } | null = null;
  private syncOverCellular: boolean | null = null;

  private running = false;
  private pumping = false;
  private pumpAgain = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private unsubscribers: (() => void)[] = [];

  constructor(private readonly database: Database) {
    let inFlight = inFlightByDatabase.get(database);
    if (!inFlight) {
      inFlight = new Map();
      inFlightByDatabase.set(database, inFlight);
    }
    this.inFlight = inFlight;
  }

  start() {
    if (this.running) return;
    this.running = true;

    const onNetwork = (state: NetInfoState) => {
      const wasOffline = this.network !== null && !this.isOnline();
      this.network = { type: state.type, connected: state.isConnected !== false };
      // Backoff earned while offline says nothing about the new connection.
      if (wasOffline && this.isOnline()) this.notBefore.clear();
      this.pump();
    };
    this.unsubscribers.push(NetInfo.addEventListener(onNetwork));
    NetInfo.fetch().then(state => {
      if (this.running && this.network === null) onNetwork(state);
    }).catch(() => {});

    this.unsubscribers.push(
      subscribePreferences(prefs => {
        this.syncOverCellular = prefs.syncOverCellular;
        this.pump();
      }),
    );
    getPreferences().then(prefs => {
      if (this.syncOverCellular === null) this.syncOverCellular = prefs.syncOverCellular;
      this.pump();
    });

    const subscription = this.photos
      .query(Q.where('status', Q.oneOf(WAITING_STATUSES)))
      .observe()
      .subscribe(() => this.pump());
    this.unsubscribers.push(() => subscription.unsubscribe());
  }

  stop() {
    this.running = false;
    this.unsubscribers.forEach(unsubscribe => unsubscribe());
    this.unsubscribers = [];
    this.clearTimer();
  }

  /** Pass null while signed out: nothing is uploaded without a matching user. */
  async setUser(userId: string | null) {
    this.userId = null;
    this.pendingUserId = userId;
    if (!userId) {
      this.clearTimer();
      return;
    }
    try {
      await this.recoverInterrupted(userId);
      await cleanupOldAttempts(this.database);
    } catch (error) {
      console.error('[UploadQueue] recovery failed:', error);
    }
    // The user may have changed again while recovery was running.
    if (this.pendingUserId !== userId) return;
    this.userId = userId;
    this.pump();
  }

  private get photos() {
    return this.database.collections.get<Photo>('photos');
  }

  private isOnline() {
    return !!this.network && this.network.connected && this.network.type !== 'none';
  }

  private canUpload() {
    if (!this.running || !this.userId || this.syncOverCellular === null || !this.isOnline()) return false;
    return !mayBeCellular(this.network!.type) || this.syncOverCellular;
  }

  private clearTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Starts as many uploads as allowed. Calls made while it runs are coalesced. */
  private async pump() {
    if (this.pumping) {
      this.pumpAgain = true;
      return;
    }
    this.pumping = true;
    try {
      do {
        this.pumpAgain = false;
        this.clearTimer();
        const wakeAt = await this.startReadyUploads();
        if (wakeAt !== null && this.running) {
          this.clearTimer();
          const delay = Math.min(Math.max(wakeAt - Date.now(), 0) + 10, MAX_TIMER_MS);
          this.timer = setTimeout(() => this.pump(), delay);
        }
      } while (this.pumpAgain);
    } catch (error) {
      console.error('[UploadQueue] could not read the queue:', error);
      if (this.running && !this.timer) {
        this.timer = setTimeout(() => this.pump(), MAX_BACKOFF_MS);
      }
    } finally {
      this.pumping = false;
    }
  }

  /** Returns when to look again, or null if nothing is waiting on time. */
  private async startReadyUploads(): Promise<number | null> {
    if (!this.canUpload()) return null;
    if (this.pausedUntil > Date.now()) return this.pausedUntil;

    const userId = this.userId!;
    const waiting = await this.photos
      .query(
        Q.where('status', Q.oneOf(WAITING_STATUSES)),
        Q.where('uploader_id', userId),
        Q.sortBy('created_at', Q.asc),
      )
      .fetch();

    let wakeAt: number | null = null;
    const wakeNoLaterThan = (time: number) => {
      wakeAt = wakeAt === null ? time : Math.min(wakeAt, time);
    };
    const usageByGallery = new Map<string, { limit: number; confirmed: number[] }>();
    const deferred: { photo: Photo; until: number }[] = [];

    for (const photo of waiting) {
      if (this.inFlight.has(photo.id)) continue;
      if (this.inFlight.size >= UPLOAD_CONCURRENCY) break;

      const now = Date.now();
      const readyAt = photo.status === 'sync_pending'
        ? photo.retryAfter ?? 0
        : this.notBefore.get(photo.id) ?? 0;
      if (readyAt > now) {
        wakeNoLaterThan(readyAt);
        continue;
      }

      let usage = usageByGallery.get(photo.galleryId);
      if (!usage) {
        const gallery = await this.database.collections
          .get<Gallery>('galleries')
          .find(photo.galleryId)
          .catch(() => null);
        usage = {
          limit: gallery?.uploadLimitPerHour || DEFAULT_UPLOAD_LIMIT,
          confirmed: await getConfirmedUploadTimes(this.database, photo.galleryId, userId),
        };
        usageByGallery.set(photo.galleryId, usage);
      }

      const { limit, confirmed } = usage;
      const blockedUntil = this.galleryBlockedUntil.get(photo.galleryId) ?? 0;
      if (blockedUntil > now || confirmed.length >= limit) {
        const slotFreesAt = confirmed.length >= limit
          ? confirmed[confirmed.length - limit] + UPLOAD_WINDOW_MS + 1
          : 0;
        const until = Math.max(blockedUntil, slotFreesAt);
        deferred.push({ photo, until });
        wakeNoLaterThan(until);
        continue;
      }

      const uploading = [...this.inFlight.values()].filter(id => id === photo.galleryId).length;
      // The last slots are taken by uploads still running; look again when they settle.
      if (confirmed.length + uploading >= limit) continue;

      // Conditions can change during the awaits above.
      if (!this.canUpload() || this.userId !== userId) return null;
      this.inFlight.set(photo.id, photo.galleryId);
      this.upload(photo.id, photo.galleryId, userId).finally(() => {
        this.inFlight.delete(photo.id);
        this.pump();
      });
    }

    if (deferred.length > 0) {
      await this.database.write(async () => {
        // Re-read: the user can delete a waiting photo at any time.
        const untilById = new Map(deferred.map(({ photo, until }) => [photo.id, until]));
        const stillWaiting = await this.photos
          .query(
            Q.where('id', Q.oneOf([...untilById.keys()])),
            Q.where('status', Q.oneOf(WAITING_STATUSES)),
          )
          .fetch();
        await this.database.batch(
          ...stillWaiting.map(photo =>
            photo.prepareUpdate(record => {
              record.status = 'sync_pending';
              record.retryAfter = untilById.get(photo.id);
            }),
          ),
        );
      });
    }
    return wakeAt;
  }

  /** Never rejects: every outcome is recorded on the photo. */
  private async upload(photoId: string, galleryId: string, userId: string): Promise<void> {
    const tempFiles: string[] = [];
    try {
      const photo = await this.claim(photoId);
      if (!photo) return;

      const originalUri = await resolveStoredFile(photo.localUri);
      if (!originalUri) throw new MissingFileError('Original photo file is missing');

      const tags = await this.database.collections
        .get<PhotoTag>('photo_tags')
        .query(Q.where('photo_id', photoId))
        .fetch();
      const { fullUri, thumbUri } = await this.resize(originalUri, tempFiles);

      const finalPhoto = await uploadPhotoFlow(
        galleryId,
        fullUri,
        thumbUri,
        tags.map(tag => tag.tagId),
        photoId, // clientId: stable across retries so the server can deduplicate
        s3Key => this.updatePhoto(photoId, record => { record.s3Key = s3Key; }),
        () => {
          if (this.userId !== userId) throw new SessionChangedError('Signed-in user changed');
        },
      );

      await updateOptimisticPhoto(this.database, photoId, finalPhoto);
      this.failures.delete(photoId);
      this.notBefore.delete(photoId);
      RNFS.unlink(stripScheme(originalUri)).catch(() => {});
      await confirmAttemptForPhoto(this.database, galleryId, userId, photoId).catch(error =>
        console.warn('[UploadQueue] could not record the upload attempt:', error),
      );
    } catch (error) {
      await this.recordFailure(photoId, galleryId, error).catch(writeError =>
        // Expected when the row was removed (deleted or signed out) mid-upload.
        console.warn(`[UploadQueue] could not record failure for ${photoId}:`, writeError),
      );
    } finally {
      tempFiles.forEach(uri => { RNFS.unlink(stripScheme(uri)).catch(() => {}); });
    }
  }

  /** Marks a waiting photo as uploading, or returns null if it no longer is one. */
  private claim(photoId: string): Promise<Photo | null> {
    return this.database.write(async () => {
      const [photo] = await this.photos
        .query(Q.where('id', photoId), Q.where('status', Q.oneOf(WAITING_STATUSES)))
        .fetch();
      if (!photo) return null;
      await this.database.batch(photo.prepareUpdate(record => { record.status = 'uploading'; }));
      return photo;
    });
  }

  private async resize(originalUri: string, tempFiles: string[]) {
    const prefs = await getPreferences();
    const original = prefs.uploadQuality === 'original';
    const make = async (size: number, quality: number) => {
      try {
        const image = await ImageResizer.createResizedImage(
          originalUri, size, size, IMAGE_FORMAT, quality, 0, undefined,
        );
        if (!image?.uri) throw new Error('No output file');
        tempFiles.push(image.uri);
        return image.uri;
      } catch (error: any) {
        throw new ResizeError(`Image resizing failed: ${error?.message ?? error}`);
      }
    };
    // One after the other, so a failure can't leave the second file untracked.
    const fullUri = await make(original ? 4032 : FULL_IMAGE_WIDTH, original ? 100 : FULL_IMAGE_QUALITY);
    const thumbUri = await make(THUMB_IMAGE_WIDTH, THUMB_IMAGE_QUALITY);
    return { fullUri, thumbUri };
  }

  private async recordFailure(photoId: string, galleryId: string, error: any) {
    const response = error?.response;
    console.warn(`[UploadQueue] upload failed photo=${photoId}:`, error?.message ?? error);

    if (error instanceof SessionChangedError) {
      await this.updatePhoto(photoId, record => { record.status = 'queued'; });
      return;
    }

    const status = response?.status;
    const code = response?.data?.code;
    if (code === PHOTO_DELETED) {
      // discardUnsyncedPhoto refuses rows that are mid-upload; this one has finished.
      await this.updatePhoto(photoId, record => { record.status = 'failed_permanent'; });
      await discardUnsyncedPhoto(this.database, photoId);
      return;
    }

    const cappedReason = error instanceof ResizeError ? 'resize' : code === INVALID_UPLOAD_KEY ? code : null;
    let permanent = error instanceof MissingFileError || code === UPLOAD_CONFLICT;
    if (cappedReason) {
      const key = `${cappedReason}:${photoId}`;
      const attempts = (this.cappedFailures.get(key) ?? 0) + 1;
      this.cappedFailures.set(key, attempts);
      permanent = attempts >= MAX_CAPPED_ATTEMPTS;
    } else if (PERMANENT_HTTP_STATUSES.includes(status)) {
      permanent = true;
    }
    if (permanent) {
      await this.updatePhoto(photoId, record => { record.status = 'failed_permanent'; });
      return;
    }

    const failures = (this.failures.get(photoId) ?? 0) + 1;
    this.failures.set(photoId, failures);

    if (status === 429) {
      const seconds = Number(response.headers?.['retry-after'] ?? response.data?.retryAfterSeconds);
      const retryMs = seconds > 0 ? seconds * 1000 : null;
      // Only the per-gallery upload limit reports these fields. Any other 429 is
      // the general API limiter, which applies to every request we make.
      if (typeof response.data?.limit === 'number' && typeof response.data?.currentCount === 'number') {
        const retryAfter = Date.now() + (retryMs ?? UPLOAD_WINDOW_MS);
        this.galleryBlockedUntil.set(galleryId, retryAfter);
        await this.updatePhoto(photoId, record => {
          record.status = 'sync_pending';
          record.retryAfter = retryAfter;
        });
        await rejectAttemptForPhoto(this.database, photoId, retryAfter);
        return;
      }
      this.pausedUntil = Date.now() + (retryMs ?? BASE_BACKOFF_MS * 5);
      this.notBefore.set(photoId, this.pausedUntil);
    } else {
      const delay = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** (failures - 1));
      this.notBefore.set(photoId, Date.now() + delay);
    }
    await this.updatePhoto(photoId, record => { record.status = 'upload_failed'; });
  }

  private async updatePhoto(photoId: string, change: (record: Photo) => void) {
    await this.database.write(async () => {
      const photo = await this.photos.find(photoId);
      await this.database.batch(photo.prepareUpdate(change));
    });
  }

  /**
   * Requeues uploads cut off when the app was killed, and repairs stored paths
   * that no longer match the app container.
   */
  private async recoverInterrupted(userId: string) {
    const rows = await this.photos
      .query(
        Q.where('status', Q.oneOf([...WAITING_STATUSES, 'uploading'])),
        Q.where('uploader_id', userId),
      )
      .fetch();
    const changes: { photo: Photo; localUri?: string; localThumbnailUri?: string }[] = [];
    for (const photo of rows) {
      if (this.inFlight.has(photo.id)) continue;
      const localUri = await resolveStoredFile(photo.localUri);
      const moved = !!localUri && localUri !== photo.localUri;
      if (!moved && photo.status !== 'uploading') continue;
      changes.push({
        photo,
        ...(moved ? { localUri, localThumbnailUri: localUri } : {}),
      });
    }
    if (changes.length === 0) return;
    await this.database.write(async () => {
      const stillThere = new Set(
        await this.photos.query(Q.where('id', Q.oneOf(changes.map(({ photo }) => photo.id)))).fetchIds(),
      );
      await this.database.batch(
        // Skip rows the user deleted while the files were being checked.
        ...changes.filter(({ photo }) => stillThere.has(photo.id)).map(({ photo, localUri, localThumbnailUri }) =>
          photo.prepareUpdate(record => {
            if (record.status === 'uploading') record.status = 'queued';
            if (localUri) record.localUri = localUri;
            if (localThumbnailUri) record.localThumbnailUri = localThumbnailUri;
          }),
        ),
      );
    });
  }
}
