import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { randomBytes, randomInt, createHash, createHmac, timingSafeEqual } from 'crypto';
import config from '../../../config/config.js';
import { redis } from '../../../libs/redis.js';
import { sendPasswordResetEmail } from '../../../libs/email.js';
import { hashEmail } from '../../../libs/emailHash.js';
import { createLogger } from '../../../libs/logger.js';
import { toMediaUrl } from '../../../libs/media.js';

const log = createLogger('auth');

const prisma = new PrismaClient();
const SALT_ROUNDS = 10;
// Compared against when an email isn't registered, so login takes as long either way
const DUMMY_PASSWORD_HASH = bcrypt.hashSync(randomBytes(32).toString('hex'), SALT_ROUNDS);
const ACCESS_TOKEN_TTL = '15m';
const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function redisKey(hashedToken: string): string {
  return `rt:${hashedToken}`;
}

function userTokenSetKey(userId: string): string {
  return `user:rts:${userId}`;
}

async function issueRefreshToken(userId: string): Promise<string> {
  const raw = randomBytes(32).toString('hex');
  const hashed = hashToken(raw);
  const pipeline = redis.pipeline();
  pipeline.setex(redisKey(hashed), REFRESH_TOKEN_TTL_SECONDS, userId);
  pipeline.sadd(userTokenSetKey(userId), hashed);
  pipeline.expire(userTokenSetKey(userId), REFRESH_TOKEN_TTL_SECONDS);
  await pipeline.exec();
  return raw;
}

export async function verifyAndRotateRefreshToken(
  raw: string,
): Promise<{ userId: string; newRefreshToken: string } | null> {
  const hashed = hashToken(raw);
  const key = redisKey(hashed);
  // Read and delete in one step, so of several parallel requests only one gets the token
  const userId = await redis.getdel(key);
  if (!userId) return null;
  await redis.srem(userTokenSetKey(userId), hashed);
  const newRefreshToken = await issueRefreshToken(userId);
  return { userId, newRefreshToken };
}

export async function revokeRefreshToken(raw: string): Promise<void> {
  const hashed = hashToken(raw);
  const userId = await redis.get(redisKey(hashed));
  const pipeline = redis.pipeline();
  pipeline.del(redisKey(hashed));
  if (userId) pipeline.srem(userTokenSetKey(userId), hashed);
  await pipeline.exec();
}

export async function revokeAllUserTokens(userId: string): Promise<void> {
  const hashes = await redis.smembers(userTokenSetKey(userId));
  if (hashes.length === 0) return;
  const pipeline = redis.pipeline();
  hashes.forEach((h) => pipeline.del(redisKey(h)));
  pipeline.del(userTokenSetKey(userId));
  await pipeline.exec();
}

export const createUser = async (email: string, password: string, name: string | undefined, handle: string) => {
  const hashedPassword = await bcrypt.hash(password, SALT_ROUNDS);

  const user = await prisma.user.create({
    data: { email, password: hashedPassword, name: name ?? null, handle },
    select: { id: true, email: true, name: true, handle: true, createdAt: true, updatedAt: true },
  });

  const accessToken = jwt.sign({ userId: user.id }, config.jwtSecret, { expiresIn: ACCESS_TOKEN_TTL });
  const refreshToken = await issueRefreshToken(user.id);
  return { user, accessToken, refreshToken };
};

export const loginUser = async (email: string, password: string) => {
  const user = await prisma.user.findUnique({ where: { email } });
  const passwordMatches = await bcrypt.compare(password, user?.password ?? DUMMY_PASSWORD_HASH);
  if (!user || !passwordMatches) return null;

  const accessToken = jwt.sign({ userId: user.id }, config.jwtSecret, { expiresIn: ACCESS_TOKEN_TTL });
  const refreshToken = await issueRefreshToken(user.id);

  const safeUser = {
    id: user.id,
    email: user.email,
    name: user.name ?? null,
    handle: user.handle,
    avatarUrl: toMediaUrl(user.avatarUrl) ?? null,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
  return { token: accessToken, refreshToken, user: safeUser };
};

export const refreshAccessToken = async (rawRefreshToken: string) => {
  const result = await verifyAndRotateRefreshToken(rawRefreshToken);
  if (!result) return null;

  const user = await prisma.user.findUnique({
    where: { id: result.userId },
    select: { id: true, email: true },
  });
  if (!user) return null;

  const accessToken = jwt.sign({ userId: user.id }, config.jwtSecret, { expiresIn: ACCESS_TOKEN_TTL });
  return { token: accessToken, refreshToken: result.newRefreshToken };
};

const RESET_CODE_TTL_SECONDS = 10 * 60; // 10 minutes
const MAX_RESET_ATTEMPTS = 5;

// Pending reset for one email: a hash of { userId, codeHash, attempts }.
function resetKey(email: string): string {
  return `pr:reset:${hashEmail(email)}`;
}

// Keyed with a server secret: a plain hash of a 6-digit code is trivial to reverse.
function hashResetCode(code: string): string {
  return createHmac('sha256', config.jwtSecret).update(code).digest('hex');
}

// Counts an attempt before the code is checked, so parallel guesses can't exceed
// the limit. Returns [userId, codeHash], or nil if there is no usable code.
const RESET_ATTEMPT_LUA = `
if redis.call('exists', KEYS[1]) == 0 then return nil end
if redis.call('hincrby', KEYS[1], 'attempts', 1) > tonumber(ARGV[1]) then
  redis.call('del', KEYS[1])
  return nil
end
return redis.call('hmget', KEYS[1], 'userId', 'codeHash')
`;

// Deletes the pending reset only if it still holds this code. Returns 1 for the
// single caller that consumed it, 0 for everyone else.
const RESET_CONSUME_LUA = `
if redis.call('hget', KEYS[1], 'codeHash') ~= ARGV[1] then return 0 end
return redis.call('del', KEYS[1])
`;

export async function requestPasswordReset(email: string): Promise<void> {
  const user = await prisma.user.findUnique({ where: { email }, select: { id: true, email: true } });

  // Always resolve — never reveal whether the email exists
  if (!user) return;

  // Not awaited: neither the response time nor a failure may reveal that the
  // email is registered. If this fails the user can request another code.
  void issueResetCode(user).catch((error) => {
    // Log only these fields. SMTP and Redis errors can contain the address or code.
    const { name, code, responseCode } = error ?? {};
    log.error({ userId: user.id, error: { name, code, responseCode } }, 'failed to send password reset code');
  });
}

/** Invalidates any outstanding reset code for this email. */
export async function clearPasswordReset(email: string): Promise<void> {
  await redis.del(resetKey(email));
}

async function issueResetCode(user: { id: string; email: string }): Promise<void> {
  const code = String(randomInt(1_000_000)).padStart(6, '0');
  const key = resetKey(user.email);

  // Replaces any earlier code for this email, along with its attempt count
  await redis
    .multi()
    .del(key)
    .hset(key, { userId: user.id, codeHash: hashResetCode(code), attempts: 0 })
    .expire(key, RESET_CODE_TTL_SECONDS)
    .exec();

  await sendPasswordResetEmail(user.email, code);
}

export async function resetPassword(email: string, code: string, newPassword: string): Promise<boolean> {
  const key = resetKey(email);
  const pending = await redis.eval(RESET_ATTEMPT_LUA, 1, key, String(MAX_RESET_ATTEMPTS)) as [string, string] | null;
  if (!pending) return false;

  const [userId, expectedHash] = pending;
  const codeHash = hashResetCode(code);
  if (!timingSafeEqual(Buffer.from(codeHash), Buffer.from(expectedHash))) return false;

  const hashedPassword = await bcrypt.hash(newPassword, SALT_ROUNDS);

  // One-time use: of several concurrent requests, only one gets past this
  const consumed = await redis.eval(RESET_CONSUME_LUA, 1, key, codeHash);
  if (consumed !== 1) return false;

  await prisma.user.update({
    where: { id: userId },
    data: { password: hashedPassword },
  });

  // Invalidate all existing sessions so old refresh tokens cannot be used
  await revokeAllUserTokens(userId);

  return true;
}
