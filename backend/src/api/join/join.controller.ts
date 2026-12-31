import type { Request, Response } from 'express';
import { z } from 'zod';
import * as joinService from './join.service.js';
import { inviteSchema } from './join.validation.js';
import { createLogger } from '../../../libs/logger.js';

const log = createLogger('join');

const NOT_FOUND = 'This invite is not valid or no longer exists.';

/**
 * POST /api/v1/join/preview
 * Show what an invite leads to before joining. Body: { code } or { type, id }.
 */
export async function previewInvite(req: Request, res: Response) {
  const userId = (req as any).user?.id as string | undefined;
  if (!userId) return res.status(401).json({ message: 'Unauthorized' });
  try {
    const { body } = inviteSchema.parse({ body: req.body });
    const preview = await joinService.previewInvite(userId, body);
    if (!preview) return res.status(404).json({ message: NOT_FOUND });
    return res.status(200).json(preview);
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ message: 'Validation failed', errors: error.flatten().fieldErrors });
    }
    log.error({ err: error }, 'invite preview failed');
    return res.status(500).json({ message: 'Failed to load invite' });
  }
}

/**
 * POST /api/v1/join
 * Join the gallery or group an invite leads to. Body: { code } or { type, id }.
 */
export async function joinByInvite(req: Request, res: Response) {
  const userId = (req as any).user?.id as string | undefined;
  if (!userId) return res.status(401).json({ message: 'Unauthorized' });
  try {
    const { body } = inviteSchema.parse({ body: req.body });
    const joined = await joinService.joinByInvite(userId, body);
    if (!joined) return res.status(404).json({ message: NOT_FOUND });
    return res.status(201).json(joined);
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ message: 'Validation failed', errors: error.flatten().fieldErrors });
    }
    log.error({ err: error }, 'join by invite failed');
    return res.status(500).json({ message: 'Failed to join' });
  }
}
