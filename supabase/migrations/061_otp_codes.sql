-- ============================================================
-- 061: WhatsApp OTP verification codes (server-only table)
-- ============================================================

CREATE TABLE IF NOT EXISTS public.otp_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  phone TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  template_name TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_otp_codes_account_phone_created
  ON public.otp_codes(account_id, phone, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_otp_codes_account_phone_unverified
  ON public.otp_codes(account_id, phone)
  WHERE verified_at IS NULL;

ALTER TABLE public.otp_codes ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.otp_codes FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.otp_codes TO service_role;
