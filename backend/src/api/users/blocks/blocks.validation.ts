import { z } from 'zod';

export const blockParamsSchema = z.object({
  params: z.object({
    userId: z.string().uuid('Invalid user id'),
  }),
});
