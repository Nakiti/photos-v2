import { z } from 'zod';
import { isJoinCode, normalizeJoinCode } from '../../../libs/joinCode.js';

// An invite is identified either by its code or, for links and QR codes, by type and id.
export const inviteSchema = z.object({
  body: z.union([
    z.object({
      code: z.string().max(64).transform(normalizeJoinCode).refine(isJoinCode, 'Invalid join code'),
    }),
    z.object({
      type: z.enum(['gallery', 'group']),
      id: z.string().uuid('Invalid id'),
    }),
  ]),
});

export type InviteDto = z.infer<typeof inviteSchema>['body'];
