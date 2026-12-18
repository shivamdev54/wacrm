import { NextResponse } from 'next/server';

import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { OtpError, verifyOtp } from '@/lib/otp/service';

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

    const code = typeof body.code === 'string' ? body.code.trim() : '';
    if (!/^\d{4,8}$/.test(code)) {
      return NextResponse.json(
        {
          error: {
            code: 'bad_request',
            message: "'code' must be a 4 to 8 digit string",
          },
        },
        { status: 400 },
      );
    }

    const result = await verifyOtp(supabaseAdmin(), {
      accountId: ctx.accountId,
      phone,
      code,
    });

    if (!result.verified) {
      return NextResponse.json(
        {
          error: {
            code: result.code,
            message: result.message,
            ...(result.remaining_attempts !== undefined
              ? { remaining_attempts: result.remaining_attempts }
              : {}),
          },
        },
        { status: result.status },
      );
    }

    return NextResponse.json({
      data: {
        verified: true,
        verified_at: result.verified_at,
      },
    });
  } catch (err) {
    if (err instanceof OtpError) {
      return NextResponse.json(
        {
          error: {
            code: err.code,
            message: err.message,
          },
        },
        { status: err.status },
      );
    }
    return toErrorResponse(err);
  }
}
