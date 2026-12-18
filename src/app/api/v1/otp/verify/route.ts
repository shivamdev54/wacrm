import { NextResponse } from 'next/server';

import { requireApiKey } from '@/lib/auth/api-context';
import { fail, ok, toApiErrorResponse } from '@/lib/api/v1/respond';
import { OtpError, verifyOtp } from '@/lib/otp/service';

export async function POST(request: Request) {
  try {
    const ctx = await requireApiKey(request, 'messages:send');

    const body = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (!body || typeof body !== 'object') {
      return fail('bad_request', 'Request body must be a JSON object', 400);
    }

    const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
    if (!phone) {
      return fail('bad_request', "'phone' is required", 400);
    }

    const rawCode = typeof body.code === 'string' ? body.code.trim() : '';
    if (!/^\d{4,8}$/.test(rawCode)) {
      return fail('bad_request', "'code' must be a 4 to 8 digit string", 400);
    }

    const result = await verifyOtp(ctx.supabase, {
      accountId: ctx.accountId,
      phone,
      code: rawCode,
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

    return ok({
      verified: true,
      verified_at: result.verified_at,
    });
  } catch (err) {
    if (err instanceof OtpError) {
      return fail(err.code, err.message, err.status);
    }
    return toApiErrorResponse(err);
  }
}
