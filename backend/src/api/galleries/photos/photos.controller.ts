import type { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import * as photosService from './photos.service.js';
import { InvalidCursorError, RateLimitError, UploadError } from './photos.service.js';
import { checkUploadRateLimit } from '../../../middleware/rateLimiter.middleware.js';
import * as galleriesService from '../galleries.service.js';
import { getPhotosQuerySchema, getPhotoChangesQuerySchema, presignBodySchema, confirmBodySchema } from './photos.validation.js';
import * as membersService from '../members/members.service.js';

/**
 * GET /api/v1/galleries/:galleryId/photos
 * List photos for a gallery (paginated).
 */
export async function getPhotosForGallery(req: Request, res: Response) {
  const userId = (req as any).user?.id as string | undefined;
  if (!userId) return res.status(401).json({ message: 'Unauthorized' });
  try {
    const { galleryId } = req.params as { galleryId: string };
    const access = await galleriesService.getGalleryDetails(userId, galleryId);
    if (!access) return res.status(403).json({ message: 'Forbidden' });

    const parsed = getPhotosQuerySchema.parse({ query: req.query });
    const { page, limit, tagId, since } = parsed.query as { page: number; limit: number; tagId?: string; since?: string };
    const result = await photosService.listPhotos(galleryId, page, limit, tagId, userId, since);
    return res.status(200).json(result);
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ message: 'Validation failed', errors: error.flatten().fieldErrors });
    }
    return res.status(500).json({ message: 'Failed to fetch photos' });
  }
}

/**
 * GET /api/v1/galleries/:galleryId/photos/sync
 * Return array of photo ids for reconciliation.
 */
export async function getPhotoIdsForSync(req: Request, res: Response) {
  const userId = (req as any).user?.id as string | undefined;
  if (!userId) return res.status(401).json({ message: 'Unauthorized' });
  const { galleryId } = req.params as { galleryId: string };
  const access = await galleriesService.getGalleryDetails(userId, galleryId);
  if (!access) return res.status(403).json({ message: 'Forbidden' });
  const photoIds = await photosService.getPhotoIdsForGallery(galleryId);
  return res.status(200).json({ photoIds });
}

/**
 * Early upload rate limit check for presign. A client retrying an upload that was
 * already confirmed starts again at presign, so let it through: confirm returns the
 * existing photo and records nothing. New uploads are still gated here and at confirm.
 */
export async function checkPresignRateLimit(req: Request, res: Response, next: NextFunction) {
  const userId = (req as any).user?.id as string | undefined;
  const { galleryId } = req.params as { galleryId: string };
  const clientId = req.body?.clientId;
  if (userId && typeof clientId === 'string' && clientId.length > 0) {
    try {
      if (await photosService.isUploadConfirmed(userId, galleryId, clientId)) return next();
    } catch (error) {
      (req as any).log?.error({ err: error, galleryId }, 'confirmed upload lookup failed');
    }
  }
  return checkUploadRateLimit(req, res, next);
}

/**
 * GET /api/v1/galleries/:galleryId/photos/changes
 * Return photos created, re-tagged or deleted since the given cursor.
 */
export async function getPhotoChanges(req: Request, res: Response) {
  const userId = (req as any).user?.id as string | undefined;
  if (!userId) return res.status(401).json({ message: 'Unauthorized' });
  try {
    const { galleryId } = req.params as { galleryId: string };
    const access = await galleriesService.getGalleryDetails(userId, galleryId);
    if (!access) return res.status(403).json({ message: 'Forbidden' });

    const { cursor, limit } = getPhotoChangesQuerySchema.parse({ query: req.query }).query;
    const result = await photosService.listPhotoChanges(galleryId, userId, cursor, limit);
    return res.status(200).json(result);
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ message: 'Validation failed', errors: error.flatten().fieldErrors });
    }
    if (error instanceof InvalidCursorError) {
      return res.status(400).json({ message: 'Invalid cursor' });
    }
    return res.status(500).json({ message: 'Failed to fetch photo changes' });
  }
}

/**
 * POST /api/v1/galleries/:galleryId/photos/presign
 * Return a presigned URL to upload a photo to S3.
 */
export async function requestPresignedUrl(req: Request, res: Response) {
  const userId = (req as any).user?.id as string | undefined;
  if (!userId) return res.status(401).json({ message: 'Unauthorized' });
  try {
    const { galleryId } = req.params as { galleryId: string };
    const access = await galleriesService.getGalleryDetails(userId, galleryId);
    if (!access) return res.status(403).json({ message: 'Forbidden' });

    const parsed = presignBodySchema.parse({ body: req.body });
    const { contentType, clientId } = parsed.body as { contentType: string; clientId?: string };
    const presign = await photosService.createPresignedUploadUrls(galleryId, contentType, userId, clientId);

    return res.status(200).json(presign);
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ message: 'Validation failed', errors: error.flatten().fieldErrors });
    }
    if (error instanceof Error && error.message === 'Forbidden') return res.status(403).json({ message: 'Forbidden' });
    (req as any).log.error({ err: error, galleryId: req.params.galleryId }, 'presign error');
    return res.status(500).json({ message: 'Failed to create presigned URL' });
  }
}

/**
 * POST /api/v1/galleries/:galleryId/photos/confirm
 * Confirm an uploaded photo and persist metadata.
 */
export async function confirmPhotoUpload(req: Request, res: Response) {
  const userId = (req as any).user?.id as string | undefined;
  if (!userId) return res.status(401).json({ message: 'Unauthorized' });
  try {
    const { galleryId } = req.params as { galleryId: string };
    const access = await galleriesService.getGalleryDetails(userId, galleryId);
    if (!access) return res.status(403).json({ message: 'Forbidden' });

    const parsed = confirmBodySchema.parse({ body: req.body });
    const { s3Key, tagIds, thumbnailKey, clientId } = parsed.body as { s3Key: string; tagIds?: string[]; thumbnailKey: string; clientId?: string };
    const photo = await photosService.confirmUploadedPhoto(userId, galleryId, s3Key, thumbnailKey, tagIds, clientId);
    return res.status(201).json(photo);
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ message: 'Validation failed', errors: error.flatten().fieldErrors });
    }
    if (error instanceof UploadError) {
      return res.status(error.status).json({ message: error.message, code: error.code });
    }
    if (error instanceof RateLimitError) {
      return res.status(429).json({
        message: 'Upload limit exceeded',
        currentCount: error.currentCount,
        limit: error.limit,
        retryAfter: 3600,
      });
    }
    (req as any).log.error({ err: error, galleryId: req.params.galleryId }, 'confirm upload error');
    return res.status(500).json({ message: 'Failed to confirm photo upload' });
  }
}

/**
 * DELETE /api/v1/galleries/:galleryId/photos/:photoId
 * Delete a photo if requester is uploader or gallery owner.
 */
export async function deletePhoto(req: Request, res: Response) {
  const userId = (req as any).user?.id as string | undefined;
  if (!userId) return res.status(401).json({ message: 'Unauthorized' });
  const { galleryId, photoId } = req.params as { galleryId: string; photoId: string };
  const allowed = await photosService.deletePhoto(userId, galleryId, photoId);
  if (!allowed) return res.status(403).json({ message: 'Forbidden' });
  return res.status(204).send();
}

/**
 * GET /api/v1/galleries/:galleryId/photos/:photoId/like
 */
export async function getPhotoLikeStatus(req: Request, res: Response) {
  const userId = (req as any).user?.id as string | undefined;
  if (!userId) return res.status(401).json({ message: 'Unauthorized' });
  const { galleryId, photoId } = req.params as { galleryId: string; photoId: string };
  try {
    const result = await photosService.getPhotoLikeStatus(userId, galleryId, photoId);
    return res.status(200).json(result);
  } catch (error: any) {
    if (error.message === 'Forbidden') return res.status(403).json({ message: 'Forbidden' });
    return res.status(500).json({ message: 'Failed to get like status' });
  }
}

/**
 * POST /api/v1/galleries/:galleryId/photos/:photoId/like
 */
export async function likePhoto(req: Request, res: Response) {
  const userId = (req as any).user?.id as string | undefined;
  if (!userId) return res.status(401).json({ message: 'Unauthorized' });
  const { galleryId, photoId } = req.params as { galleryId: string; photoId: string };
  try {
    const result = await photosService.likePhoto(userId, galleryId, photoId);
    return res.status(200).json(result);
  } catch (error: any) {
    if (error.message === 'Forbidden') return res.status(403).json({ message: 'Forbidden' });
    if (error.message === 'Not found') return res.status(404).json({ message: 'Photo not found' });
    return res.status(500).json({ message: 'Failed to like photo' });
  }
}

/**
 * DELETE /api/v1/galleries/:galleryId/photos/:photoId/like
 */
export async function unlikePhoto(req: Request, res: Response) {
  const userId = (req as any).user?.id as string | undefined;
  if (!userId) return res.status(401).json({ message: 'Unauthorized' });
  const { galleryId, photoId } = req.params as { galleryId: string; photoId: string };
  try {
    const result = await photosService.unlikePhoto(userId, galleryId, photoId);
    return res.status(200).json(result);
  } catch (error: any) {
    if (error.message === 'Forbidden') return res.status(403).json({ message: 'Forbidden' });
    return res.status(500).json({ message: 'Failed to unlike photo' });
  }
}

/**
 * GET /api/v1/galleries/:galleryId/photos/liked
 * Returns IDs of photos liked by the current user in a gallery.
 */
export async function getLikedPhotoIds(req: Request, res: Response) {
  const userId = (req as any).user?.id as string | undefined;
  if (!userId) return res.status(401).json({ message: 'Unauthorized' });
  const { galleryId } = req.params as { galleryId: string };
  try {
    const photoIds = await photosService.getMyLikedPhotoIds(userId, galleryId);
    return res.status(200).json({ photoIds });
  } catch {
    return res.status(500).json({ message: 'Failed to fetch liked photos' });
  }
}

/**
 * GET /api/v1/galleries/:galleryId/photos/deleted-since
 * Returns photo IDs soft-deleted since a given timestamp. Used for delta reconciliation.
 */
export async function getDeletedPhotoIds(req: Request, res: Response) {
  const userId = (req as any).user?.id as string | undefined;
  if (!userId) return res.status(401).json({ message: 'Unauthorized' });
  const { galleryId } = req.params as { galleryId: string };
  const { since } = req.query as { since?: string };
  if (!since) return res.status(400).json({ message: 'since is required' });
  try {
    const access = await galleriesService.getGalleryDetails(userId, galleryId);
    if (!access) return res.status(403).json({ message: 'Forbidden' });
    const deletedIds = await photosService.getDeletedPhotoIdsSince(galleryId, since);
    return res.status(200).json({ deletedIds });
  } catch {
    return res.status(500).json({ message: 'Failed to fetch deleted photo IDs' });
  }
}




