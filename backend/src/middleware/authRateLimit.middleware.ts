import type { Request, Response, NextFunction } from 'express';
import { redis } from '../../libs/redis.js';
import { hashEmail } from '../../libs/emailHash.js';
import { createLogger } from '../../libs/logger.js';
import { HIT_LUA } from './apiRateLimit.middleware.js';

const log = createLogger('authRateLimit');

const MINUTES = 60;
const HOURS = 60 * MINUTES;

type AuthAction = 'register' | 'login' | 'refresh' | 'forgot' | 'reset' | 'delete-account';

interface Limit {
  by: 'ip' | 'email' | 'ip-email' | 'user';
  max: number;
  windowSeconds: number;
}

// Each action has its own buckets. Per-IP caps are loose because everyone on one
// Wi-Fi (e.g. at an event) shares an address; the per-email limits are the strict
// ones. Per-IP limits come first, so that a blocked IP can't go on to use up
// someone else's per-email allowance.
const LIMITS: Record<AuthAction, Limit[]> = {
  register: [{ by: 'ip', max: 100, windowSeconds: 15 * MINUTES }],
  login: [
    { by: 'ip', max: 200, windowSeconds: 15 * MINUTES },
    { by: 'ip-email', max: 10, windowSeconds: 15 * MINUTES },
  ],
  // Every signed-in device refreshes about every 15 minutes. The token is 256-bit
  // random, so guessing isn't a concern; this only bounds load.
  refresh: [{ by: 'ip', max: 1000, windowSeconds: 15 * MINUTES }],
  // Each reset code allows 5 guesses, so the per-email limit here also bounds how
  // many guesses an attacker gets by requesting new codes.
  forgot: [
    { by: 'ip', max: 50, windowSeconds: 15 * MINUTES },
    { by: 'email', max: 5, windowSeconds: 1 * HOURS },
  ],
  reset: [
    { by: 'ip', max: 100, windowSeconds: 15 * MINUTES },
    { by: 'ip-email', max: 10, windowSeconds: 15 * MINUTES },
  ],
  // Per user, not per IP: the caller holds a valid token, and guesses at the password
  // must be limited however many addresses they come from. Needs isAuthenticated first.
  'delete-account': [{ by: 'user', max: 5, windowSeconds: 15 * MINUTES }],
};

// Use Express's `req.ip`, which derives the client IP from X-Forwarded-For only
// as far as the trusted proxy hops (see `app.set('trust proxy', ...)`). This is
// not spoofable past our own proxy chain, unlike reading the raw header.
function getClientIp(req: Request): string {
  return req.ip ?? req.socket?.remoteAddress ?? 'unknown';
}

// Returns null when the limit needs an email and the request has none. Validation
// rejects such a request anyway, and the per-IP limit still counts it.
function getBucket(by: Limit['by'], req: Request): string | null {
  const ip = getClientIp(req);
  if (by === 'ip') return `ip:${ip}`;
  if (by === 'user') return `user:${(req as any).user?.id}`;

  const email: unknown = req.body?.email;
  if (typeof email !== 'string') return null;
  return by === 'email' ? `email:${hashEmail(email)}` : `ip-email:${ip}:${hashEmail(email)}`;
}

export const authRateLimit = (action: AuthAction) => async (req: Request, res: Response, next: NextFunction) => {
  try {
    for (const { by, max, windowSeconds } of LIMITS[action]) {
      const bucket = getBucket(by, req);
      if (!bucket) continue;

      const [count, ttl] = await redis.eval(
        HIT_LUA,
        1,
        `auth:ratelimit:${action}:${bucket}`,
        String(windowSeconds),
      ) as [number, number];

      if (count > max) {
        const retryAfter = ttl > 0 ? ttl : windowSeconds;
        res.setHeader('Retry-After', String(retryAfter));
        return res.status(429).json({
          message: 'Too many attempts. Please try again later.',
          retryAfterSeconds: retryAfter,
        });
      }
    }
  } catch (error) {
    // Redis failure — fail CLOSED for auth. Unlike the general API limiter
    // (which favours availability), losing brute-force protection on
    // login/reset is a security risk, so we reject rather than silently allow
    // unlimited attempts. Logged at error level so the outage alerts.
    log.error({ err: error }, 'auth rate limiter error — failing closed (503)');
    return res.status(503).json({
      message: 'Service temporarily unavailable. Please try again shortly.',
    });
  }
  next();
};
