import type { Request, Response, NextFunction } from 'express';
import { redis } from '../../libs/redis.js';
import { createLogger } from '../../libs/logger.js';

const log = createLogger('reportRateLimit');

const MAX_REPORTS = 20;
const WINDOW_SECONDS = 60 * 60; // 1 hour

// Counts the request and sets the expiry in one step, so a key can't be left
// without one. Returns [count, secondsUntilReset].
const HIT_LUA = `
local count = redis.call('incr', KEYS[1])
if redis.call('ttl', KEYS[1]) < 0 then
  redis.call('expire', KEYS[1], ARGV[1])
end
return {count, redis.call('ttl', KEYS[1])}
`;

/** Limits how many reports one user can send. Must run after isAuthenticated. */
export const reportRateLimit = async (req: Request, res: Response, next: NextFunction) => {
  const userId = (req as any).user?.id as string | undefined;
  if (!userId) return res.status(401).json({ message: 'Unauthorized' });

  try {
    const [count, ttl] = await redis.eval(
      HIT_LUA,
      1,
      `report:ratelimit:${userId}`,
      String(WINDOW_SECONDS),
    ) as [number, number];

    if (count > MAX_REPORTS) {
      res.setHeader('Retry-After', String(ttl));
      return res.status(429).json({
        message: 'Too many reports. Please try again later.',
        retryAfterSeconds: ttl,
      });
    }
  } catch (error) {
    // Being able to report matters more than the limit, so allow it if Redis is down.
    log.error({ err: error }, 'report rate limiter error, failing open');
  }
  next();
};
