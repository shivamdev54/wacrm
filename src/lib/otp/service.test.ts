import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockResolveConversationByPhone = vi.fn();
const mockSendMessageToConversation = vi.fn();

vi.mock('@/lib/whatsapp/resolve-conversation', () => ({
  resolveConversationByPhone: (...args: unknown[]) =>
    mockResolveConversationByPhone(...args),
}));

vi.mock('@/lib/whatsapp/send-message', async () => {
  const actual = await vi.importActual<typeof import('@/lib/whatsapp/send-message')>(
    '@/lib/whatsapp/send-message',
  );
  return {
    ...actual,
    sendMessageToConversation: (...args: unknown[]) =>
      mockSendMessageToConversation(...args),
  };
});

import { sendOtp, verifyOtp, OtpError } from './service';
import { hashOtpCode } from './crypto';
import { SendMessageError } from '@/lib/whatsapp/send-message';

interface OtpRow {
  id: string;
  account_id: string;
  phone: string;
  code_hash: string;
  template_name: string;
  expires_at: string;
  attempts: number;
  max_attempts: number;
  verified_at: string | null;
  created_at: string;
}

interface TemplateRow {
  id: string;
  account_id: string;
  name: string;
  language: string;
  status: string;
}

function makeFakeDb(initialOtpRows: OtpRow[] = [], templates?: TemplateRow[]) {
  const otpRows = [...initialOtpRows];
  const tplRows: TemplateRow[] = templates ?? [
    {
      id: 'tpl-1',
      account_id: 'acc-1',
      name: 'login_template',
      language: 'en',
      status: 'APPROVED',
    },
  ];
  let seq = 1;

  const db = {
    from(table: string) {
      const filters: Array<{ op: string; col: string; val: unknown }> = [];
      let orderCol: string | null = null;
      let orderAsc = true;
      let limitVal: number | null = null;
      let pendingUpdate: Record<string, unknown> | null = null;
      let pendingInsert: Record<string, unknown> | null = null;

      function applyOtpFilters(rows: OtpRow[]) {
        return rows.filter((r) =>
          filters.every((f) => {
            const v = (r as unknown as Record<string, unknown>)[f.col];
            if (f.op === 'eq') return v === f.val;
            if (f.op === 'is') return v === f.val;
            if (f.op === 'gte') return String(v) >= String(f.val);
            if (f.op === 'gt') return String(v) > String(f.val);
            return true;
          }),
        );
      }

      const chain: Record<string, unknown> = {
        select() {
          return chain;
        },
        eq(col: string, val: unknown) {
          filters.push({ op: 'eq', col, val });
          return chain;
        },
        is(col: string, val: unknown) {
          filters.push({ op: 'is', col, val });
          return chain;
        },
        gte(col: string, val: unknown) {
          filters.push({ op: 'gte', col, val });
          return chain;
        },
        gt(col: string, val: unknown) {
          filters.push({ op: 'gt', col, val });
          return chain;
        },
        order(col: string, opts?: { ascending?: boolean }) {
          orderCol = col;
          orderAsc = opts?.ascending ?? true;
          return chain;
        },
        limit(n: number) {
          limitVal = n;
          return chain;
        },
        insert(payload: Record<string, unknown>) {
          pendingInsert = payload;
          return chain;
        },
        update(payload: Record<string, unknown>) {
          pendingUpdate = payload;
          return chain;
        },
        then(
          resolve: (value: { data: unknown; error: null }) => void,
          reject?: (err: unknown) => void,
        ) {
          try {
            if (table === 'otp_codes') {
              if (pendingUpdate) {
                const matched = applyOtpFilters(otpRows);
                for (const row of matched) {
                  Object.assign(row, pendingUpdate);
                }
                resolve({ data: matched, error: null });
                return;
              }
              let res = applyOtpFilters(otpRows);
              if (orderCol) {
                const col = orderCol;
                res = [...res].sort((a, b) => {
                  const av = String((a as unknown as Record<string, unknown>)[col] ?? '');
                  const bv = String((b as unknown as Record<string, unknown>)[col] ?? '');
                  return orderAsc ? av.localeCompare(bv) : bv.localeCompare(av);
                });
              }
              if (limitVal !== null) res = res.slice(0, limitVal);
              resolve({ data: res, error: null });
              return;
            }
            if (table === 'message_templates') {
              let res = tplRows.filter((r) =>
                filters.every((f) => {
                  const v = (r as unknown as Record<string, unknown>)[f.col];
                  return f.op === 'eq' ? v === f.val : true;
                }),
              );
              if (limitVal !== null) res = res.slice(0, limitVal);
              resolve({ data: res, error: null });
              return;
            }
            resolve({ data: [], error: null });
          } catch (e) {
            if (reject) reject(e);
          }
        },
        async single() {
          if (table === 'otp_codes' && pendingInsert) {
            const newRow: OtpRow = {
              id: `otp-${seq++}`,
              account_id: String(pendingInsert.account_id),
              phone: String(pendingInsert.phone),
              code_hash: String(pendingInsert.code_hash),
              template_name: String(pendingInsert.template_name),
              expires_at: String(pendingInsert.expires_at),
              attempts: 0,
              max_attempts: 5,
              verified_at: null,
              created_at: new Date().toISOString(),
            };
            otpRows.push(newRow);
            return { data: newRow, error: null };
          }
          return { data: null, error: null };
        },
        async maybeSingle() {
          if (table === 'otp_codes') {
            if (pendingUpdate) {
              const matched = applyOtpFilters(otpRows);
              if (matched.length === 0) return { data: null, error: null };
              Object.assign(matched[0], pendingUpdate);
              return { data: matched[0], error: null };
            }
            let res = applyOtpFilters(otpRows);
            if (orderCol) {
              const col = orderCol;
              res = [...res].sort((a, b) => {
                const av = String((a as unknown as Record<string, unknown>)[col] ?? '');
                const bv = String((b as unknown as Record<string, unknown>)[col] ?? '');
                return orderAsc ? av.localeCompare(bv) : bv.localeCompare(av);
              });
            }
            return { data: res[0] ?? null, error: null };
          }
          return { data: null, error: null };
        },
      };
      return chain;
    },
  };

  return { db: db as unknown as Parameters<typeof sendOtp>[0], otpRows };
}

const ORIGINAL_KEY = process.env.ENCRYPTION_KEY;

beforeEach(() => {
  process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  mockResolveConversationByPhone.mockReset().mockResolvedValue({
    conversationId: 'conv-1',
    contactId: 'contact-1',
    contactCreated: false,
    conversationCreated: false,
  });
  mockSendMessageToConversation.mockReset().mockResolvedValue({
    messageId: 'msg-1',
    whatsappMessageId: 'wamid.123',
  });
});

afterEach(() => {
  if (ORIGINAL_KEY === undefined) delete process.env.ENCRYPTION_KEY;
  else process.env.ENCRYPTION_KEY = ORIGINAL_KEY;
});

describe('sendOtp', () => {
  it('sends OTP template, invalidates prior unverified codes, and stores only the hash', async () => {
    const now = new Date('2026-12-17T10:00:00.000Z');
    const priorCreated = new Date(now.getTime() - 120_000).toISOString();
    const priorExpires = new Date(now.getTime() + 300_000).toISOString();

    const { db, otpRows } = makeFakeDb([
      {
        id: 'otp-old',
        account_id: 'acc-1',
        phone: '+919016750188',
        code_hash: 'oldhash',
        template_name: 'login_template',
        expires_at: priorExpires,
        attempts: 0,
        max_attempts: 5,
        verified_at: null,
        created_at: priorCreated,
      },
    ]);

    const res = await sendOtp(db, {
      accountId: 'acc-1',
      phone: '+91 90167 50188',
      now,
    });

    expect(res.phone).toBe('+919016750188');
    expect(res.whatsapp_message_id).toBe('wamid.123');
    expect((res as unknown as Record<string, unknown>).code).toBeUndefined();
    expect(otpRows[0].expires_at).toBe(now.toISOString());
    expect(otpRows).toHaveLength(2);
    expect(otpRows[1].code_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(mockSendMessageToConversation).toHaveBeenCalledWith(
      db,
      'acc-1',
      expect.objectContaining({
        messageType: 'template',
        templateName: 'login_template',
        templateLanguage: 'en',
        templateMessageParams: {
          body: [expect.stringMatching(/^\d{6}$/)],
        },
      }),
    );
  });

  it('enforces 60-second cooldown between sends', async () => {
    const now = new Date('2026-12-17T10:00:00.000Z');
    const { db } = makeFakeDb([
      {
        id: 'otp-recent',
        account_id: 'acc-1',
        phone: '+919016750188',
        code_hash: 'h',
        template_name: 'login_template',
        expires_at: new Date(now.getTime() + 600_000).toISOString(),
        attempts: 0,
        max_attempts: 5,
        verified_at: null,
        created_at: new Date(now.getTime() - 25_000).toISOString(),
      },
    ]);

    await expect(
      sendOtp(db, { accountId: 'acc-1', phone: '+919016750188', now }),
    ).rejects.toMatchObject({
      code: 'rate_limited',
      status: 429,
      retryAfterSeconds: 35,
    });
    expect(mockSendMessageToConversation).not.toHaveBeenCalled();
  });

  it('enforces max 5 sends per 60-minute rolling window', async () => {
    const now = new Date('2026-12-17T10:00:00.000Z');
    const rows: OtpRow[] = [2, 10, 20, 30, 40].map((minsAgo, idx) => ({
      id: `otp-${idx}`,
      account_id: 'acc-1',
      phone: '+919016750188',
      code_hash: 'h',
      template_name: 'login_template',
      expires_at: new Date(now.getTime() + 600_000).toISOString(),
      attempts: 0,
      max_attempts: 5,
      verified_at: null,
      created_at: new Date(now.getTime() - minsAgo * 60_000).toISOString(),
    }));
    const { db } = makeFakeDb(rows);

    await expect(
      sendOtp(db, { accountId: 'acc-1', phone: '+919016750188', now }),
    ).rejects.toMatchObject({
      code: 'rate_limited',
      status: 429,
    });
    expect(mockSendMessageToConversation).not.toHaveBeenCalled();
  });

  it('does not persist an otp_codes row if Meta send fails', async () => {
    mockSendMessageToConversation.mockRejectedValueOnce(
      new SendMessageError('meta_error', 'Meta rejected', 502),
    );
    const { db, otpRows } = makeFakeDb([]);

    await expect(
      sendOtp(db, { accountId: 'acc-1', phone: '+919016750188' }),
    ).rejects.toBeInstanceOf(OtpError);
    expect(otpRows).toHaveLength(0);
  });
});

describe('verifyOtp', () => {
  it('verifies a valid code once and rejects reuse', async () => {
    const now = new Date('2026-12-17T10:00:00.000Z');
    const { db } = makeFakeDb([
      {
        id: 'otp-1',
        account_id: 'acc-1',
        phone: '+919016750188',
        code_hash: hashOtpCode('acc-1', '+919016750188', '654321'),
        template_name: 'login_template',
        expires_at: new Date(now.getTime() + 300_000).toISOString(),
        attempts: 0,
        max_attempts: 5,
        verified_at: null,
        created_at: now.toISOString(),
      },
    ]);

    const first = await verifyOtp(db, {
      accountId: 'acc-1',
      phone: '+919016750188',
      code: '654321',
      now,
    });
    expect(first).toEqual({
      verified: true,
      verified_at: now.toISOString(),
    });

    const second = await verifyOtp(db, {
      accountId: 'acc-1',
      phone: '+919016750188',
      code: '654321',
      now,
    });
    expect(second).toMatchObject({
      verified: false,
      code: 'not_found',
      status: 404,
    });
  });

  it('increments attempts on invalid code and locks out at max_attempts', async () => {
    const now = new Date('2026-12-17T10:00:00.000Z');
    const { db, otpRows } = makeFakeDb([
      {
        id: 'otp-1',
        account_id: 'acc-1',
        phone: '+919016750188',
        code_hash: hashOtpCode('acc-1', '+919016750188', '654321'),
        template_name: 'login_template',
        expires_at: new Date(now.getTime() + 300_000).toISOString(),
        attempts: 4,
        max_attempts: 5,
        verified_at: null,
        created_at: now.toISOString(),
      },
    ]);

    const wrong = await verifyOtp(db, {
      accountId: 'acc-1',
      phone: '+919016750188',
      code: '000000',
      now,
    });
    expect(wrong).toMatchObject({
      verified: false,
      code: 'invalid_code',
      status: 400,
      remaining_attempts: 0,
    });
    expect(otpRows[0].attempts).toBe(5);

    const locked = await verifyOtp(db, {
      accountId: 'acc-1',
      phone: '+919016750188',
      code: '654321',
      now,
    });
    expect(locked).toMatchObject({
      verified: false,
      code: 'max_attempts_exceeded',
      status: 429,
      remaining_attempts: 0,
    });
  });

  it('rejects expired codes with 410 expired', async () => {
    const now = new Date('2026-12-17T10:10:00.000Z');
    const { db } = makeFakeDb([
      {
        id: 'otp-1',
        account_id: 'acc-1',
        phone: '+919016750188',
        code_hash: hashOtpCode('acc-1', '+919016750188', '654321'),
        template_name: 'login_template',
        expires_at: new Date(now.getTime() - 1000).toISOString(),
        attempts: 0,
        max_attempts: 5,
        verified_at: null,
        created_at: new Date(now.getTime() - 600_000).toISOString(),
      },
    ]);

    const res = await verifyOtp(db, {
      accountId: 'acc-1',
      phone: '+919016750188',
      code: '654321',
      now,
    });
    expect(res).toMatchObject({
      verified: false,
      code: 'expired',
      status: 410,
    });
  });
});
