import { z } from 'zod';

export const REPORT_REASONS = ['SPAM', 'NUDITY', 'HARASSMENT', 'HATE', 'VIOLENCE', 'ILLEGAL', 'OTHER'] as const;

export const createReportSchema = z.object({
  body: z.object({
    targetType: z.enum(['PHOTO', 'USER', 'GALLERY']),
    targetId: z.string().uuid('Invalid target id'),
    reason: z.enum(REPORT_REASONS),
    details: z.string().trim().max(1000, 'Details must be at most 1000 characters').optional(),
  }),
});

export type CreateReportDto = z.infer<typeof createReportSchema>['body'];
