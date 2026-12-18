import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';

/**
 * Generate a cryptographically secure random numeric OTP string
 * using `crypto.randomInt`, zero-padded to `digits` (default 6).
 */
export function generateOtpCode(digits = 6): string {
  if (!Number.isInteger(digits) || digits < 4 || digits > 8) {
    throw new Error('OTP digits must be an integer between 4 and 8');
  }
  const max = 10 ** digits;
  return randomInt(0, max).toString().padStart(digits, '0');
}

function getHmacKey(): string {
  const key = process.env.ENCRYPTION_KEY?.trim();
  if (!key) {
    throw new Error(
      'ENCRYPTION_KEY environment variable is required for OTP hashing',
    );
  }
  return key;
}

/**
 * Deterministic HMAC-SHA256 digest of an OTP code, domain-separated by
 * `accountId` and `phone` so hashes cannot be reused across tenants or
 * phone numbers.
 */
export function hashOtpCode(
  accountId: string,
  phone: string,
  code: string,
): string {
  const key = getHmacKey();
  return createHmac('sha256', key)
    .update(`${accountId}:${phone}:${code}`)
    .digest('hex');
}

/**
 * Constant-time verification of a candidate OTP code against a stored
 * HMAC-SHA256 hex digest.
 */
export function verifyOtpHash(
  accountId: string,
  phone: string,
  code: string,
  expectedHash: string,
): boolean {
  if (!expectedHash) return false;
  const candidate = hashOtpCode(accountId, phone, code);
  const a = Buffer.from(candidate, 'hex');
  const b = Buffer.from(expectedHash, 'hex');
  if (a.length === 0 || a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}
