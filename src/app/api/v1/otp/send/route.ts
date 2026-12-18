import { requireApiKey } from '@/lib/auth/api-context';
import { fail, ok, toApiErrorResponse } from '@/lib/api/v1/respond';
import { OtpError, sendOtp } from '@/lib/otp/service';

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

    if (
      body.ttl_seconds !== undefined &&
      (typeof body.ttl_seconds !== 'number' || !Number.isFinite(body.ttl_seconds))
    ) {
      return fail('bad_request', "'ttl_seconds' must be a finite number", 400);
    }

    const result = await sendOtp(ctx.supabase, {
      accountId: ctx.accountId,
      phone,
      templateName:
        typeof body.template_name === 'string' ? body.template_name : undefined,
      templateLanguage:
        typeof body.template_language === 'string'
          ? body.template_language
          : undefined,
      ttlSeconds:
        typeof body.ttl_seconds === 'number' ? body.ttl_seconds : undefined,
      name: typeof body.name === 'string' ? body.name : null,
    });

    return ok(result, 201);
  } catch (err) {
    if (err instanceof OtpError) {
      const headers =
        err.status === 429 && err.retryAfterSeconds !== undefined
          ? { 'Retry-After': String(err.retryAfterSeconds) }
          : undefined;
      return fail(err.code, err.message, err.status, headers);
    }
    return toApiErrorResponse(err);
  }
}
