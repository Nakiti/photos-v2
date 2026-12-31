import type { Request, Response, NextFunction } from 'express';
import { redis } from '../../libs/redis.js';
import { createLogger } from '../../libs/logger.js';
import { HIT_LUA } from './apiRateLimit.middleware.js';

const log = createLogger('joinCodeRateLimit');

const WINDOW_SECONDS = 15 * 60;
const MAX_LOOKUPS = 10;

/**
 * Strict per-user limit on join code lookups, because codes are short enough to
 * guess at. Lookups by id are not counted: ids are random UUIDs. Must run after
 * isAuthenticated.
 */
export const joinCodeRateLimit = async (req: Request, res: Response, next: NextFunction) => {
  if (typeof req.body?.code !== 'string') return next();

  const userId = (req as any).user?.id as string | undefined;
  if (!userId) return res.status(401).json({ message: 'Unauthorized' });

  try {
    const [count, ttl] = await redis.eval(
      HIT_LUA,
      1,
      `join:ratelimit:user:${userId}`,
      String(WINDOW_SECONDS),
    ) as [number, number];

    if (count > MAX_LOOKUPS) {
      const retryAfter = ttl > 0 ? ttl : WINDOW_SECONDS;
      res.setHeader('Retry-After', String(retryAfter));
      return res.status(429).json({
        message: 'Too many attempts. Please try again later.',
        retryAfterSeconds: retryAfter,
      });
    }
  } catch (error) {
    // Fail closed, as authRateLimit does: without the limit codes could be guessed.
    // Invite links keep working.
    log.error({ err: error }, 'join code rate limiter error, failing closed (503)');
    return res.status(503).json({
      message: 'Service temporarily unavailable. Please try again shortly.',
    });
  }
  next();
};
