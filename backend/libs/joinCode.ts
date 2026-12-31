import { randomInt } from 'crypto';

// Excludes O/0/I/1/L to avoid visual ambiguity
const CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

// 31^8 is about 8.5e11 (39 bits). Lookups are limited to a few per user (see
// joinCodeRateLimit), so guessing a code isn't practical even with many in use.
export const JOIN_CODE_LENGTH = 8;

const JOIN_CODE_PATTERN = new RegExp(`^[${CHARS}]{${JOIN_CODE_LENGTH}}$`);

export function generateJoinCode(): string {
  let code = '';
  for (let i = 0; i < JOIN_CODE_LENGTH; i++) {
    code += CHARS[randomInt(CHARS.length)];
  }
  return code;
}

/** Codes are shown as ABCD-EFGH and may be typed in any case, with spaces or dashes. */
export function normalizeJoinCode(input: string): string {
  return input.replace(/[\s-]/g, '').toUpperCase();
}

export function isJoinCode(code: string): boolean {
  return JOIN_CODE_PATTERN.test(code);
}
