// Must match backend/libs/joinCode.ts
const JOIN_CODE_PATTERN = /^[A-HJKMNP-Z2-9]{8}$/;

/** Reads a typed code, ignoring case, spaces and dashes. Returns null if it can't be one. */
export function parseJoinCode(input: string): string | null {
  const code = input.replace(/[\s-]/g, '').toUpperCase();
  return JOIN_CODE_PATTERN.test(code) ? code : null;
}

export const formatJoinCode = (code: string) => `${code.slice(0, 4)}-${code.slice(4)}`;
