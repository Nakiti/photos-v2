import { useDatabase } from '@nozbe/watermelondb/react';
import { useEffect, useState } from 'react';
import { Q } from '@nozbe/watermelondb';
import Gallery from '../db/models/Gallery';
import PhotoAttempt from '../db/models/PhotoAttempt';
import { DEFAULT_UPLOAD_LIMIT, UPLOAD_WINDOW_MS } from '../services/rateLimit.service';
import { useAuth } from './useAuth';

/**
 * Hook to check upload rate limits for a gallery.
 * Observes gallery settings and local attempts in real-time.
 * @param galleryId - Gallery ID
 * @returns Rate limit state and info
 */
export function useUploadRateLimit(galleryId: string | null) {
  const database = useDatabase();
  const { user } = useAuth();
  // Kept as a value: WatermelonDB emits the same record instance on every change,
  // so storing the record would not re-render when its limit arrives.
  const [galleryLimit, setGalleryLimit] = useState<number | null>(null);
  const [attempts, setAttempts] = useState<PhotoAttempt[]>([]);
  const [canUpload, setCanUpload] = useState(true);
  const [currentCount, setCurrentCount] = useState(0);
  const [retryAfter, setRetryAfter] = useState<number | undefined>();

  // Observe gallery for rate limit settings
  useEffect(() => {
    setGalleryLimit(null);
    if (!galleryId) return;

    const subscription = database.collections
      .get<Gallery>('galleries')
      .query(Q.where('id', galleryId))
      .observeWithColumns(['upload_limit_per_hour'])
      .subscribe(([gallery]) => {
        setGalleryLimit(gallery ? gallery.uploadLimitPerHour || DEFAULT_UPLOAD_LIMIT : null);
      });

    return () => subscription.unsubscribe();
  }, [database, galleryId]);

  // Observe attempts for this user/gallery
  useEffect(() => {
    if (!galleryId || !user?.id) {
      setAttempts([]);
      return;
    }

    const attemptsCollection = database.collections.get<PhotoAttempt>('photo_attempts');
    const now = Date.now();
    const oneHourAgo = now - UPLOAD_WINDOW_MS;

    const subscription = attemptsCollection
      .query(
        Q.and(
          Q.where('gallery_id', galleryId),
          Q.where('user_id', user.id),
          Q.where('attempted_at', Q.gte(oneHourAgo))
        )
      )
      .observeWithColumns(['status', 'attempted_at', 'retry_after'])
      .subscribe(setAttempts);

    return () => subscription.unsubscribe();
  }, [database, galleryId, user?.id]);

  // Calculate rate limit state
  useEffect(() => {
    if (!galleryId || !user?.id || galleryLimit === null) {
      setCanUpload(true);
      setCurrentCount(0);
      return;
    }

    // The query's start time is fixed when the screen opens, so drop attempts
    // that have left the window since.
    const windowStart = Date.now() - UPLOAD_WINDOW_MS;
    const pendingAttempts = attempts.filter(
      (a) => a.attemptedAt > windowStart && (a.status === 'pending' || a.status === 'confirmed')
    );
    const rejectedAttempts = attempts.filter((a) => a.status === 'rejected');

    const count = pendingAttempts.length;
    const allowed = count < galleryLimit;

    // Find the earliest retry time from rejected attempts
    const retryTimes = rejectedAttempts
      .filter((a) => a.retryAfter)
      .map((a) => a.retryAfter!)
      .filter((t) => t > Date.now());

    const minRetryAfter = retryTimes.length > 0 ? Math.min(...retryTimes) : undefined;

    setCanUpload(allowed);
    setCurrentCount(count);
    setRetryAfter(minRetryAfter);
  }, [galleryId, user?.id, galleryLimit, attempts]);

  const limit = galleryLimit ?? DEFAULT_UPLOAD_LIMIT;
  const remainingCount = Math.max(0, limit - currentCount);

  // Calculate minutes until retry
  const retryAfterMinutes = retryAfter
    ? Math.ceil((retryAfter - Date.now()) / 60000)
    : undefined;

  return {
    canUpload,
    currentCount,
    remainingCount,
    limit,
    retryAfter,
    retryAfterMinutes,
    isLoading: galleryLimit === null && !!galleryId,
  };
}

