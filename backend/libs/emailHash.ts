import { createHash } from 'crypto';

/**
 * Emails are matched case-insensitively by MySQL's collation, but Redis keys are
 * case-sensitive, so anything keyed by email must use the same normalised form.
 */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Hash of the normalised email, for Redis keys (no plain addresses in Redis). */
export function hashEmail(email: string): string {
  return createHash('sha256').update(normalizeEmail(email)).digest('hex');
}
