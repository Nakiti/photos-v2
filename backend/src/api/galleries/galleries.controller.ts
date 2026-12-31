// src/api/galleries/galleries.controller.ts
import type { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import * as galleriesService from './galleries.service.js';
import * as groupsService from '../groups/groups.service.js';
import {
  createGallerySchema,
  updateGallerySchema,
  joinByLinkSchema,
  iconPresignSchema,
  searchGalleriesSchema,
  transferOwnershipSchema,
  type CreateGalleryDto,
  type UpdateGalleryDto,
} from './galleries.validation.js';
import { generateIconPresignedUrl } from './galleries.service.js';
import { checkUploadLimit } from '../../../libs/rateLimiter.js';
import { createLogger } from '../../../libs/logger.js';

const log = createLogger('galleries');

/**
 * POST /api/v1/galleries
 * Create a new gallery with the authenticated user as owner.
 */
export async function createGallery(req: Request, res: Response) {
  const ownerId = (req as any).user?.id as string | undefined;
  if (!ownerId) {
    return res.status(401).json({ message: 'Unauthorized' });
  }

  try {
    // 1. Validate the request body
    const parsed = createGallerySchema.parse({ body: req.body });
    const galleryData = parsed.body as CreateGalleryDto;

    if (galleryData.communityId) {
      const community = await groupsService.getGroupDetails(ownerId, galleryData.communityId);
      if (!community) {
        return res.status(404).json({ message: 'Community not found or inaccessible' });
      }
    }

    // 2. Call the service with the full data object
    const result = await galleriesService.createGallery(ownerId, galleryData);

    // 3. Return the entire result
    //    This will be { gallery } or { gallery, uploadInfo }
    return res.status(201).json(result);

  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({
        message: 'Validation failed',
        errors: error.flatten().fieldErrors
      });
    }
    log.error({ err: error }, 'create gallery failed');
    return res.status(500).json({ message: 'Failed to create gallery' });
  }
}

/**
 * GET /api/v1/galleries
 * List galleries owned by or shared with the user.
 */
export async function getMyGalleries(req: Request, res: Response) {
  const userId = (req as any).user?.id as string | undefined;
  if (!userId) return res.status(401).json({ message: 'Unauthorized' });
  const galleries = await galleriesService.getMyGalleries(userId);
  return res.status(200).json(galleries);
}

/**
 * GET /api/v1/galleries/:galleryId
 * Get details for a gallery if the user has access.
 */
export async function getGalleryDetails(req: Request, res: Response) {
  const userId = (req as any).user?.id as string | undefined;
  if (!userId) return res.status(401).json({ message: 'Unauthorized' });
  const { galleryId } = req.params as { galleryId: string };
  const gallery = await galleriesService.getGalleryDetails(userId, galleryId);
  if (!gallery) return res.status(404).json({ message: 'Gallery not found' });
  return res.status(200).json(gallery);
}

/**
 * PUT /api/v1/galleries/:galleryId
 * Update gallery fields (owner only).
 */
export async function updateGallery(req: Request, res: Response) {
  const ownerId = (req as any).user?.id as string | undefined;
  if (!ownerId) return res.status(401).json({ message: 'Unauthorized' });
  const { galleryId } = req.params as { galleryId: string };

  try {
    const parsed = updateGallerySchema.parse({ body: req.body });
    const data = parsed.body as UpdateGalleryDto;
    // Ownership check before update
    const existing = await galleriesService.getGalleryDetails(ownerId, galleryId);
    if (!existing || existing.ownerId !== ownerId) {
      return res.status(403).json({ message: 'Forbidden' });
    }

    const updated = await galleriesService.updateGallery(ownerId, galleryId, data as any);
    return res.status(200).json(updated);
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ message: 'Validation failed', errors: error.flatten().fieldErrors });
    }
    log.error({ err: error, galleryId }, 'update gallery failed');
    return res.status(500).json({ message: 'Failed to update gallery' });
  }
}

/**
 * GET /api/v1/galleries/:galleryId/share-link
 * Get the invite link and join code for sharing a gallery (members only).
 */
export async function getShareLink(req: Request, res: Response) {
  const userId = (req as any).user?.id as string | undefined;
  if (!userId) return res.status(401).json({ message: 'Unauthorized' });
  const { galleryId } = req.params as { galleryId: string };
  try {
    const invite = await galleriesService.createGalleryShareLink(userId, galleryId);
    return res.status(200).json(invite);
  } catch (e: any) {
    if (e?.message?.includes('not found')) return res.status(404).json({ message: e.message });
    return res.status(500).json({ message: 'Failed to generate share link' });
  }
}

/**
 * DELETE /api/v1/galleries/:galleryId
 * Delete gallery (owner only).
 */
export async function deleteGallery(req: Request, res: Response) {
  const ownerId = (req as any).user?.id as string | undefined;
  if (!ownerId) return res.status(401).json({ message: 'Unauthorized' });
  const { galleryId } = req.params as { galleryId: string };
  const result = await galleriesService.deleteGallery(ownerId, galleryId);
  if (!result) return res.status(403).json({ message: 'Forbidden' });
  return res.status(204).send();
}

/**
 * POST /api/v1/galleries/join/:shareableLink
 * Join a gallery via public shareable link.
 */
export async function joinGalleryByLink(req: Request, res: Response) {
  const userId = (req as any).user?.id as string | undefined;
  if (!userId) return res.status(401).json({ message: 'Unauthorized' });
  try {
    const parsed = joinByLinkSchema.parse({ params: req.params });
    const { shareableLink } = parsed.params as { shareableLink: string };
    const gallery = await galleriesService.joinGalleryByLink(userId, shareableLink);
    if (!gallery) return res.status(404).json({ message: 'Invalid link' });
    return res.status(200).json(gallery);
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ message: 'Validation failed', errors: error.flatten().fieldErrors });
    }
    return res.status(500).json({ message: 'Failed to join gallery' });
  }
}

/**
 * GET /api/v1/galleries/:galleryId/photos/sync
 * Return an array of photo ids for reconciliation (members only).
 */
export async function reconcileGalleryPhotos(req: Request, res: Response) {
  const userId = (req as any).user?.id as string | undefined;
  if (!userId) return res.status(401).json({ message: 'Unauthorized' });
  const { galleryId } = req.params as { galleryId: string };
  const access = await galleriesService.getGalleryDetails(userId, galleryId);
  if (!access) return res.status(403).json({ message: 'Forbidden' });
  const photoIds = await galleriesService.getPhotoIdsForGallery(galleryId);
  return res.status(200).json({ photoIds });
}

/**
 * GET /api/v1/galleries/community/:communityId
 * List galleries that belong to a specific community (accessible to members).
 */
export async function getGalleriesByCommunity(req: Request, res: Response) {
  const userId = (req as any).user?.id as string | undefined;
  if (!userId) return res.status(401).json({ message: 'Unauthorized' });
  const { communityId } = req.params as { communityId: string };

  const community = await groupsService.getGroupDetails(userId, communityId);
  if (!community) {
    return res.status(404).json({ message: 'Community not found' });
  }

  const galleries = await galleriesService.getGalleriesByCommunityId(communityId);
  return res.status(200).json(galleries);
}


/**
 * POST /api/v1/galleries/:galleryId/icon/presign
 * Generates a presigned URL for a gallery icon upload.
 */
export const requestIconUpload = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { galleryId } = req.params as { galleryId: string };
    const userId = (req as any).user.id; // From isAuthenticated middleware

    // The service will handle permission checks
    const { contentType } = iconPresignSchema.parse({ body: req.body ?? {} }).body;
    const { presignedUrl, finalUrl } = await generateIconPresignedUrl(userId, galleryId, contentType);

    res.status(200).json({ presignedUrl, finalUrl });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ message: 'Validation failed', errors: error.flatten().fieldErrors });
    }
    // Handle errors (e.g., if user is not the owner)
    if ((error as any).message === 'Forbidden') {
      return res.status(403).json({ message: 'You do not have permission to change this icon.' });
    }
    if ((error as any).message === 'Not found') {
      return res.status(404).json({ message: 'Gallery not found' });
    }
    next(error);
  }
};

/**
 * GET /api/v1/galleries/search
 * Search through galleries the user has access to with optional filters
 * Query params: search, name, type, location, limit, offset
 */
export async function searchGalleries(req: Request, res: Response) {
  const userId = (req as any).user?.id as string | undefined;
  if (!userId) return res.status(401).json({ message: 'Unauthorized' });

  try {
    const parsed = searchGalleriesSchema.parse({ query: req.query });
    const filters = parsed.query;

    // Build filters object conditionally to satisfy exactOptionalPropertyTypes
    const searchFilters: Parameters<typeof galleriesService.searchGalleries>[1] = {
      limit: filters.limit,
      offset: filters.offset,
    };

    if (filters.search !== undefined) searchFilters.search = filters.search;
    if (filters.name !== undefined) searchFilters.name = filters.name;
    if (filters.type !== undefined) searchFilters.type = filters.type;
    if (filters.location !== undefined) searchFilters.location = filters.location;

    const result = await galleriesService.searchGalleries(userId, searchFilters);
    return res.status(200).json(result);
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({
        message: 'Validation failed',
        errors: error.flatten().fieldErrors,
      });
    }
    log.error({ err: error }, 'search galleries failed');
    return res.status(500).json({ message: 'Failed to search galleries' });
  }
}

/**
 * PUT /api/v1/galleries/:galleryId/transfer-ownership
 * Transfer gallery ownership to another accepted member (owner only).
 */
export async function transferOwnership(req: Request, res: Response) {
  const currentOwnerId = (req as any).user?.id as string | undefined;
  if (!currentOwnerId) return res.status(401).json({ message: 'Unauthorized' });
  const { galleryId } = req.params as { galleryId: string };
  try {
    const parsed = transferOwnershipSchema.parse({ body: req.body });
    const { newOwnerId } = parsed.body;
    const result = await galleriesService.transferOwnership(currentOwnerId, galleryId, newOwnerId);
    if (!result) return res.status(403).json({ message: 'Forbidden' });
    return res.status(200).json(result);
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ message: 'Validation failed', errors: error.flatten().fieldErrors });
    }
    if (error instanceof Error && error.message.includes('member of the gallery')) {
      return res.status(400).json({ message: error.message });
    }
    return res.status(500).json({ message: 'Failed to transfer ownership' });
  }
}

/**
 * GET /api/v1/galleries/:galleryId/rate-limit-state
 * Get current rate limit state for the authenticated user in this gallery.
 */
export async function getRateLimitState(req: Request, res: Response) {
  const userId = (req as any).user?.id as string | undefined;
  if (!userId) return res.status(401).json({ message: 'Unauthorized' });

  try {
    const { galleryId } = req.params as { galleryId: string };
    
    // Check access to gallery
    const access = await galleriesService.getGalleryDetails(userId, galleryId);
    if (!access) return res.status(403).json({ message: 'Forbidden' });

    // Get current rate limit state
    const result = await checkUploadLimit(userId, galleryId);
    const now = Date.now();
    const windowResetAt = now + (60 * 60 * 1000); // 1 hour from now
    
    // Generate state token (simple hash for now)
    const stateToken = Buffer.from(`${galleryId}:${userId}:${result.currentCount}:${windowResetAt}`).toString('base64');

    return res.status(200).json({
      galleryId,
      uploadLimitPerHour: result.limit,
      currentCount: result.currentCount,
      windowResetAt,
      stateToken,
    });
  } catch (error) {
    log.error({ err: error }, 'rate limit state error');
    return res.status(500).json({ message: 'Failed to get rate limit state' });
  }
}
