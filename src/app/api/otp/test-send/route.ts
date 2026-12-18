import { NextResponse } from 'next/server';

import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { OtpError, sendOtp } from '@/lib/otp/service';

export async function POST(request: Request) {
  try {
    const ctx = await getCurrentAccount();

    const body = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (!body || typeof body !== 'object') {
      return NextResponse.json(
        { error: { code: 'bad_request', message: 'Request body must be a JSON object' } },
        { status: 400 },
      );
    }

    const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
    if (!phone) {
      return NextResponse.json(
        { error: { code: 'bad_request', message: "'phone' is required" } },
        { status: 400 },
      );
    }

    if (
      body.ttl_seconds !== undefined &&
      (typeof body.ttl_seconds !== 'number' || !Number.isFinite(body.ttl_seconds))
    ) {
      return NextResponse.json(
        {
          error: {
            code: 'bad_request',
            message: "'ttl_seconds' must be a finite number",
          },
        },
        { status: 400 },
      );
    }

    const result = await sendOtp(supabaseAdmin(), {
      accountId: ctx.accountId,
      phone,
      templateName:
        typeof body.template_name === 'string' ? body.template_name : undefined,
      ttlSeconds:
        typeof body.ttl_seconds === 'number' ? body.ttl_seconds : undefined,
    });

    return NextResponse.json({ data: result }, { status: 201 });
  } catch (err) {
    if (err instanceof OtpError) {
      const headers =
        err.status === 429 && err.retryAfterSeconds !== undefined
          ? { 'Retry-After': String(err.retryAfterSeconds) }
          : undefined;
      return NextResponse.json(
        {
          error: {
            code: err.code,
            message: err.message,
            ...(err.retryAfterSeconds !== undefined
              ? { retry_after_seconds: err.retryAfterSeconds }
              : {}),
          },
        },
        { status: err.status, headers },
      );
    }
    return toErrorResponse(err);
  }
}
