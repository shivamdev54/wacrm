import type { SupabaseClient } from '@supabase/supabase-js';

import { parseInternationalPhone } from '@/lib/whatsapp/phone-utils';
import { resolveConversationByPhone } from '@/lib/whatsapp/resolve-conversation';
import {
  sendMessageToConversation,
  SendMessageError,
} from '@/lib/whatsapp/send-message';
import { generateOtpCode, hashOtpCode, verifyOtpHash } from './crypto';

export const DEFAULT_OTP_TEMPLATE = 'login_template';
export const OTP_COOLDOWN_SECONDS = 60;
export const OTP_HOURLY_MAX_SENDS = 5;
export const OTP_HOURLY_WINDOW_MS = 60 * 60 * 1000;
export const OTP_MIN_TTL_SECONDS = 60;
export const OTP_MAX_TTL_SECONDS = 600;
export const OTP_DEFAULT_TTL_SECONDS = 600;

export class OtpError extends Error {
  readonly code: string;
  readonly status: number;
  readonly retryAfterSeconds?: number;

  constructor(
    code: string,
    message: string,
    status: number,
    opts?: { retryAfterSeconds?: number },
  ) {
    super(message);
    this.name = 'OtpError';
    this.code = code;
    this.status = status;
    this.retryAfterSeconds = opts?.retryAfterSeconds;
  }
}

export interface SendOtpArgs {
  accountId: string;
  phone: string;
  templateName?: string;
  templateLanguage?: string;
  ttlSeconds?: number;
  name?: string | null;
  now?: Date;
}

export interface SendOtpResult {
  otp_id: string;
  phone: string;
  expires_at: string;
  whatsapp_message_id: string;
}

export interface VerifyOtpArgs {
  accountId: string;
  phone: string;
  code: string;
  now?: Date;
}

export type VerifyOtpResult =
  | {
      verified: true;
      verified_at: string;
    }
  | {
      verified: false;
      code: 'not_found' | 'expired' | 'max_attempts_exceeded' | 'invalid_code';
      message: string;
      status: 400 | 404 | 410 | 429;
      remaining_attempts?: number;
    };

function clampTtl(ttlSeconds?: number): number {
  if (ttlSeconds === undefined || !Number.isFinite(ttlSeconds)) {
    return OTP_DEFAULT_TTL_SECONDS;
  }
  return Math.min(
    OTP_MAX_TTL_SECONDS,
    Math.max(OTP_MIN_TTL_SECONDS, Math.floor(ttlSeconds)),
  );
}

function normalizeE164(rawPhone: string): string {
  const digits = parseInternationalPhone(rawPhone);
  if (!digits) {
    throw new OtpError(
      'bad_request',
      'Invalid phone number; E.164 format required (e.g. +14155550123)',
      400,
    );
  }
  return `+${digits}`;
}

/**
 * Generate, send via WhatsApp template, and persist a hashed OTP code.
 * Enforces DB-backed 60s cooldown and 5-per-hour rolling cap per
 * `(account_id, phone)`, and never persists an OTP row if the Meta
 * send fails. Never returns or logs the plaintext OTP code.
 */
export async function sendOtp(
  db: SupabaseClient,
  args: SendOtpArgs,
): Promise<SendOtpResult> {
  const normalizedPhone = normalizeE164(args.phone);
  const templateName = args.templateName?.trim() || DEFAULT_OTP_TEMPLATE;
  const ttlSeconds = clampTtl(args.ttlSeconds);
  const now = args.now ?? new Date();
  const nowMs = now.getTime();
  const windowStartIso = new Date(nowMs - OTP_HOURLY_WINDOW_MS).toISOString();

  // 1. DB-backed rate limiting (cooldown + 5 sends per 60-minute rolling window).
  const { data: recentRows, error: rateErr } = await db
    .from('otp_codes')
    .select('id, created_at')
    .eq('account_id', args.accountId)
    .eq('phone', normalizedPhone)
    .gte('created_at', windowStartIso)
    .order('created_at', { ascending: false });

  if (rateErr) {
    throw new OtpError('internal', 'Failed to check OTP rate limits', 500);
  }

  const recent = recentRows ?? [];
  if (recent.length > 0) {
    const latestMs = new Date(recent[0].created_at as string).getTime();
    const cooldownEndsMs = latestMs + OTP_COOLDOWN_SECONDS * 1000;
    if (cooldownEndsMs > nowMs) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((cooldownEndsMs - nowMs) / 1000),
      );
      throw new OtpError(
        'rate_limited',
        `Please wait ${retryAfterSeconds}s before requesting another OTP`,
        429,
        { retryAfterSeconds },
      );
    }

    if (recent.length >= OTP_HOURLY_MAX_SENDS) {
      const oldestInWindowMs = new Date(
        recent[recent.length - 1].created_at as string,
      ).getTime();
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((oldestInWindowMs + OTP_HOURLY_WINDOW_MS - nowMs) / 1000),
      );
      throw new OtpError(
        'rate_limited',
        'Hourly OTP send limit reached for this phone number',
        429,
        { retryAfterSeconds },
      );
    }
  }

  // 2. Resolve and verify the approved WhatsApp template.
  let tplQuery = db
    .from('message_templates')
    .select('id, name, language, status')
    .eq('account_id', args.accountId)
    .eq('name', templateName);

  if (args.templateLanguage?.trim()) {
    tplQuery = tplQuery.eq('language', args.templateLanguage.trim());
  }

  const { data: tplRows, error: tplErr } = await tplQuery.limit(5);
  if (tplErr) {
    throw new OtpError('internal', 'Failed to look up WhatsApp template', 500);
  }

  const templates = tplRows ?? [];
  if (templates.length === 0) {
    throw new OtpError(
      'template_not_found',
      `Template '${templateName}' was not found for this account`,
      422,
    );
  }

  const approvedTemplate = templates.find(
    (t) => typeof t.status === 'string' && t.status.toUpperCase() === 'APPROVED',
  );
  if (!approvedTemplate) {
    throw new OtpError(
      'template_not_approved',
      `Template '${templateName}' is not approved by Meta`,
      422,
    );
  }

  const resolvedLanguage =
    args.templateLanguage?.trim() ||
    (approvedTemplate.language as string | undefined) ||
    'en';

  // 3. Generate code + hash, invalidate prior unverified codes, and send.
  const code = generateOtpCode(6);
  const codeHash = hashOtpCode(args.accountId, normalizedPhone, code);
  const nowIso = now.toISOString();
  const expiresAtIso = new Date(nowMs + ttlSeconds * 1000).toISOString();

  await db
    .from('otp_codes')
    .update({ expires_at: nowIso })
    .eq('account_id', args.accountId)
    .eq('phone', normalizedPhone)
    .is('verified_at', null)
    .gt('expires_at', nowIso);

  let sendResult: { messageId: string; whatsappMessageId: string };
  try {
    const resolved = await resolveConversationByPhone(
      db,
      args.accountId,
      normalizedPhone,
      args.name ?? null,
    );

    sendResult = await sendMessageToConversation(db, args.accountId, {
      conversationId: resolved.conversationId,
      messageType: 'template',
      templateName,
      templateLanguage: resolvedLanguage,
      templateMessageParams: {
        body: [code],
      },
    });
  } catch (err) {
    if (err instanceof SendMessageError) {
      throw new OtpError(err.code, err.message, err.status);
    }
    throw err;
  }

  // 4. Persist the hashed OTP only after Meta accepts the template send.
  const { data: inserted, error: insertErr } = await db
    .from('otp_codes')
    .insert({
      account_id: args.accountId,
      phone: normalizedPhone,
      code_hash: codeHash,
      template_name: templateName,
      expires_at: expiresAtIso,
    })
    .select('id, expires_at')
    .single();

  if (insertErr || !inserted) {
    throw new OtpError('internal', 'Failed to persist OTP verification record', 500);
  }

  return {
    otp_id: inserted.id as string,
    phone: normalizedPhone,
    expires_at: inserted.expires_at as string,
    whatsapp_message_id: sendResult.whatsappMessageId,
  };
}

/**
 * Verify a submitted OTP code against the latest unverified `otp_codes`
 * row for `(account_id, phone)`. Enforces expiry, attempt caps, and
 * single-use verification.
 */
export async function verifyOtp(
  db: SupabaseClient,
  args: VerifyOtpArgs,
): Promise<VerifyOtpResult> {
  const normalizedPhone = normalizeE164(args.phone);
  const trimmedCode = args.code.trim();
  if (!/^\d{4,8}$/.test(trimmedCode)) {
    throw new OtpError('bad_request', 'OTP code must be 4 to 8 digits', 400);
  }

  const now = args.now ?? new Date();
  const nowIso = now.toISOString();

  const { data: row, error: fetchErr } = await db
    .from('otp_codes')
    .select('id, code_hash, expires_at, attempts, max_attempts')
    .eq('account_id', args.accountId)
    .eq('phone', normalizedPhone)
    .is('verified_at', null)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (fetchErr) {
    throw new OtpError('internal', 'Failed to look up OTP code', 500);
  }

  if (!row) {
    return {
      verified: false,
      code: 'not_found',
      message: 'No pending OTP found for this phone number',
      status: 404,
    };
  }

  const expiresAtMs = new Date(row.expires_at as string).getTime();
  if (expiresAtMs <= now.getTime()) {
    return {
      verified: false,
      code: 'expired',
      message: 'OTP code has expired',
      status: 410,
    };
  }

  const attempts = (row.attempts as number) ?? 0;
  const maxAttempts = (row.max_attempts as number) ?? 5;
  if (attempts >= maxAttempts) {
    return {
      verified: false,
      code: 'max_attempts_exceeded',
      message: 'Maximum verification attempts exceeded',
      status: 429,
      remaining_attempts: 0,
    };
  }

  const matches = verifyOtpHash(
    args.accountId,
    normalizedPhone,
    trimmedCode,
    row.code_hash as string,
  );

  if (!matches) {
    const nextAttempts = attempts + 1;
    const remaining = Math.max(0, maxAttempts - nextAttempts);
    await db
      .from('otp_codes')
      .update({ attempts: nextAttempts })
      .eq('id', row.id as string)
      .eq('account_id', args.accountId);

    return {
      verified: false,
      code: 'invalid_code',
      message: 'Invalid OTP code',
      status: 400,
      remaining_attempts: remaining,
    };
  }

  const { data: claimed, error: verifyErr } = await db
    .from('otp_codes')
    .update({ verified_at: nowIso })
    .eq('id', row.id as string)
    .eq('account_id', args.accountId)
    .is('verified_at', null)
    .select('verified_at')
    .maybeSingle();

  if (verifyErr) {
    throw new OtpError('internal', 'Failed to mark OTP as verified', 500);
  }
  if (!claimed) {
    return {
      verified: false,
      code: 'not_found',
      message: 'No pending OTP found for this phone number',
      status: 404,
    };
  }

  return {
    verified: true,
    verified_at: (claimed.verified_at as string) || nowIso,
  };
}
