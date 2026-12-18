import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { generateOtpCode, hashOtpCode, verifyOtpHash } from './crypto';

const ORIGINAL_KEY = process.env.ENCRYPTION_KEY;

beforeEach(() => {
  process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
});

afterEach(() => {
  if (ORIGINAL_KEY === undefined) {
    delete process.env.ENCRYPTION_KEY;
  } else {
    process.env.ENCRYPTION_KEY = ORIGINAL_KEY;
  }
});

describe('generateOtpCode', () => {
  it('generates a 6-digit zero-padded numeric string within 000000–999999', () => {
    for (let i = 0; i < 100; i++) {
      const code = generateOtpCode();
      expect(code).toMatch(/^\d{6}$/);
      const num = Number(code);
      expect(num).toBeGreaterThanOrEqual(0);
      expect(num).toBeLessThanOrEqual(999999);
    }
  });

  it('supports custom digit lengths between 4 and 8', () => {
    expect(generateOtpCode(4)).toMatch(/^\d{4}$/);
    expect(generateOtpCode(8)).toMatch(/^\d{8}$/);
    expect(() => generateOtpCode(3)).toThrow();
    expect(() => generateOtpCode(9)).toThrow();
  });
});

describe('hashOtpCode & verifyOtpHash', () => {
  it('produces a deterministic 64-char hex HMAC-SHA256', () => {
    const h1 = hashOtpCode('acc-1', '+919016750188', '042819');
    const h2 = hashOtpCode('acc-1', '+919016750188', '042819');
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
  });

  it('verifies matching codes and rejects wrong codes, phones, or accounts', () => {
    const hash = hashOtpCode('acc-1', '+919016750188', '042819');
    expect(verifyOtpHash('acc-1', '+919016750188', '042819', hash)).toBe(true);
    expect(verifyOtpHash('acc-1', '+919016750188', '042818', hash)).toBe(false);
    expect(verifyOtpHash('acc-1', '+919016750189', '042819', hash)).toBe(false);
    expect(verifyOtpHash('acc-2', '+919016750188', '042819', hash)).toBe(false);
    expect(verifyOtpHash('acc-1', '+919016750188', '042819', '')).toBe(false);
  });

  it('throws a clear error when ENCRYPTION_KEY is missing', () => {
    delete process.env.ENCRYPTION_KEY;
    expect(() => hashOtpCode('acc-1', '+919016750188', '123456')).toThrow(
      /ENCRYPTION_KEY/,
    );
  });
});
