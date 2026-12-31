import type { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import config from '../../config/config.js';
import { redis } from '../../libs/redis.js';
import { createLogger } from '../../libs/logger.js';

const log = createLogger('apiRateLimit');

// Baseline, coarse safety net applied to every API route. Stricter, more
// specific limiters still apply on top of this (auth routes, upload confirm).
const WINDOW_SECONDS = Number(process.env.API_RATE_LIMIT_WINDOW_SECONDS) || 60;
const MAX_REQUESTS = Number(process.env.API_RATE_LIMIT_MAX) || 300;

// Mirrors authRateLimit.middleware.ts. Uses `req.ip`, which respects the
// configured `trust proxy` hop count and so isn't spoofable past our own proxy
// chain (HARD-4).
function getClientIp(req: Request): string {
  return req.ip ?? req.socket?.remoteAddress ?? 'unknown';
}

// This limiter runs before the auth middleware, so the token is verified here.
// Only a valid signature counts: an unverified user id would let a caller pick
// a fresh bucket for every request, or burn through someone else's.
function getVerifiedUserId(req: Request): string | null {
  const token = req.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1];
  if (!token) return null;
  try {
    const { userId } = jwt.verify(token, config.jwtSecret) as { userId?: unknown };
    return typeof userId === 'string' && userId ? userId : null;
  } catch {
    return null;
  }
}

// Prefer a stable per-user identity when the request carries a valid token so a
// single user behind a shared NAT/IP isn't throttled by their neighbours;
// fall back to IP for everything else.
function getIdentifier(req: Request): string {
  const userId = getVerifiedUserId(req);
  if (userId) return `user:${userId}`;
  return `ip:${getClientIp(req)}`;
}

// Counts the request and sets the window expiry in one step. Checking the TTL
// (not just count == 1) also repairs a key left without an expiry, which would
// otherwise block its owner forever. Returns [count, secondsUntilReset].
export const HIT_LUA = `
local count = redis.call('incr', KEYS[1])
local ttl = redis.call('ttl', KEYS[1])
if ttl < 0 then
  redis.call('expire', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {count, ttl}
`;

export const apiRateLimit = async (req: Request, res: Response, next: NextFunction) => {
  const key = `api:ratelimit:${getIdentifier(req)}`;

  try {
    const [count, ttl] = await redis.eval(
      HIT_LUA,
      1,
      key,
      String(WINDOW_SECONDS),
    ) as [number, number];

    if (count > MAX_REQUESTS) {
      const retryAfter = ttl > 0 ? ttl : WINDOW_SECONDS;
      res.setHeader('Retry-After', String(retryAfter));
      return res.status(429).json({
        message: 'Too many requests. Please slow down and try again later.',
        retryAfterSeconds: retryAfter,
      });
    }

    next();
  } catch (error) {
    // Redis failure — fail open so the API stays available if Redis is down.
    log.error({ err: error }, 'api rate limiter error, failing open');
    next();
  }
};
