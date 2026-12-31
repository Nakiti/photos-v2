// src/api/galleries/galleries.validation.ts
import { z } from 'zod';

export const createGallerySchema = z.object({
  body: z.object({
    name: z.string().min(2, 'Name is required').max(100, 'Name must be at most 100 characters'),
    description: z.string().trim().max(500, 'Description must be at most 500 characters').optional(),
    type: z.enum(['GROUP', 'EVENT']),
    iconUrl: z.string().url().optional(),
    startDate: z.string().datetime().optional(),
    endDate: z.string().datetime().optional(),
    location: z.string().max(200).optional(),
    communityId: z.string().uuid('Invalid community id').optional(),
  }),
});

export type CreateGalleryDto = z.infer<typeof createGallerySchema>['body'];

export const updateGallerySchema = z.object({
  body: z.object({
    name: z.string().min(2).max(100).optional(),
    description: z.string().trim().max(500, 'Description must be at most 500 characters').nullable().optional(),
    iconUrl: z.string().url().optional(),
    startDate: z.string().datetime().nullable().optional(),
    endDate: z.string().datetime().nullable().optional(),
    location: z.string().max(200).nullable().optional(),
    addPermission: z.enum(['ANYONE', 'ADMIN']).optional(),
    deletePermission: z.enum(['ADMINS_AUTHORS', 'ADMIN']).optional(),
    defaultTagId: z.string().optional(),
  }),
});

export type UpdateGalleryDto = z.infer<typeof updateGallerySchema>['body'];

export const transferOwnershipSchema = z.object({
  body: z.object({
    newOwnerId: z.string().uuid('Invalid user id'),
  }),
});

export type TransferOwnershipDto = z.infer<typeof transferOwnershipSchema>['body'];

export const joinByLinkSchema = z.object({
  params: z.object({
    shareableLink: z.string().min(1, 'shareableLink is required'),
  }),
});

// The upload must use the content type the URL was signed for, so the client declares it.
export const iconPresignSchema = z.object({
  body: z.object({
    contentType: z.enum(['image/jpeg', 'image/png']).optional().default('image/jpeg'),
  }),
});

// Schema for searching galleries
export const searchGalleriesSchema = z.object({
  query: z.object({
    search: z.string().max(100).optional(),
    name: z.string().max(100).optional(),
    type: z.enum(['GROUP', 'EVENT']).optional(),
    location: z.string().max(200).optional(),
    limit: z.coerce.number().int().positive().max(100).optional().default(20),
    offset: z.coerce.number().int().nonnegative().optional().default(0),
  }),
});

export type SearchGalleriesDto = z.infer<typeof searchGalleriesSchema>['query'];


