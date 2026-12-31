import type { Request, Response } from 'express';
import * as blocksService from './blocks.service.js';
import { blockParamsSchema } from './blocks.validation.js';

/**
 * GET /api/v1/users/me/blocks
 */
export async function getMyBlocks(req: Request, res: Response) {
  const userId = (req as any).user?.id as string | undefined;
  if (!userId) return res.status(401).json({ message: 'Unauthorized' });
  const users = await blocksService.listBlocks(userId);
  return res.status(200).json({ users });
}

/**
 * POST /api/v1/users/:userId/block
 */
export async function blockUser(req: Request, res: Response) {
  const blockerId = (req as any).user?.id as string | undefined;
  if (!blockerId) return res.status(401).json({ message: 'Unauthorized' });

  const parsed = blockParamsSchema.safeParse({ params: req.params });
  if (!parsed.success) {
    return res.status(400).json({ message: 'Validation failed', errors: parsed.error.flatten().fieldErrors });
  }
  const { userId } = parsed.data.params;
  if (userId === blockerId) return res.status(400).json({ message: 'You cannot block yourself' });

  const blocked = await blocksService.blockUser(blockerId, userId);
  if (!blocked) return res.status(404).json({ message: 'User not found' });
  return res.status(204).send();
}

/**
 * DELETE /api/v1/users/:userId/block
 */
export async function unblockUser(req: Request, res: Response) {
  const blockerId = (req as any).user?.id as string | undefined;
  if (!blockerId) return res.status(401).json({ message: 'Unauthorized' });

  const parsed = blockParamsSchema.safeParse({ params: req.params });
  if (!parsed.success) {
    return res.status(400).json({ message: 'Validation failed', errors: parsed.error.flatten().fieldErrors });
  }
  await blocksService.unblockUser(blockerId, parsed.data.params.userId);
  return res.status(204).send();
}
