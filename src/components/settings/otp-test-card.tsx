'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Loader2,
  Send,
  ShieldCheck,
  AlertCircle,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { withBasePath } from '@/lib/base-path';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { extractVariableIndices } from '@/lib/whatsapp/template-validators';
import type { MessageTemplate } from '@/types';

interface OtpTestCardProps {
  templates: MessageTemplate[];
}

interface SendSuccessState {
  phone: string;
  expiresAt: string;
}

interface VerifySuccessState {
  verifiedAt: string;
}

function pickDefaultTemplate(approved: MessageTemplate[]): string {
  if (approved.length === 0) return '';
  const login = approved.find((t) => t.name === 'login_template');
  if (login) return login.name;
  const auth = approved.find((t) => t.category === 'Authentication');
  if (auth) return auth.name;
  const singleVar = approved.find(
    (t) => extractVariableIndices(t.body_text).length > 0,
  );
  return (singleVar ?? approved[0]).name;
}

export function OtpTestCard({ templates }: OtpTestCardProps) {
  const approvedTemplates = useMemo(() => {
    const approved = templates.filter(
      (t) => (t.status || '').toUpperCase() === 'APPROVED',
    );
    return [...approved].sort((a, b) => {
      const aAuth = a.category === 'Authentication' ? 0 : 1;
      const bAuth = b.category === 'Authentication' ? 0 : 1;
      if (aAuth !== bAuth) return aAuth - bAuth;
      const aVar = extractVariableIndices(a.body_text).length > 0 ? 0 : 1;
      const bVar = extractVariableIndices(b.body_text).length > 0 ? 0 : 1;
      if (aVar !== bVar) return aVar - bVar;
      return a.name.localeCompare(b.name);
    });
  }, [templates]);

  const loginTemplatePending = useMemo(() => {
    const login = templates.find((t) => t.name === 'login_template');
    return Boolean(login && (login.status || '').toUpperCase() !== 'APPROVED');
  }, [templates]);

  const [phone, setPhone] = useState('');
  const [selectedTemplate, setSelectedTemplate] = useState(() =>
    pickDefaultTemplate(approvedTemplates),
  );
  const [sending, setSending] = useState(false);
  const [sendResult, setSendResult] = useState<SendSuccessState | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);

  const [code, setCode] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [verifyResult, setVerifyResult] = useState<VerifySuccessState | null>(
    null,
  );
  const [verifyError, setVerifyError] = useState<string | null>(null);

  useEffect(() => {
    if (
      !selectedTemplate ||
      !approvedTemplates.some((t) => t.name === selectedTemplate)
    ) {
      setSelectedTemplate(pickDefaultTemplate(approvedTemplates));
    }
  }, [approvedTemplates, selectedTemplate]);

  async function handleSendOtp() {
    setSending(true);
    setSendError(null);
    setSendResult(null);
    setVerifyResult(null);
    setVerifyError(null);

    try {
      const res = await fetch(withBasePath('/api/otp/test-send'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phone: phone.trim(),
          template_name: selectedTemplate || undefined,
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        data?: { phone?: string; expires_at?: string };
        error?: { code?: string; message?: string; retry_after_seconds?: number };
      } | null;

      if (!res.ok || !json?.data) {
        const retry = json?.error?.retry_after_seconds;
        const msg =
          json?.error?.message || `Failed to send OTP (${res.status})`;
        setSendError(
          retry && !msg.includes(`${retry}s`)
            ? `${msg} (retry in ${retry}s)`
            : msg,
        );
        return;
      }

      setSendResult({
        phone: json.data.phone || phone.trim(),
        expiresAt: json.data.expires_at || '',
      });
    } catch {
      setSendError('Network error while sending OTP');
    } finally {
      setSending(false);
    }
  }

  async function handleVerifyOtp() {
    setVerifying(true);
    setVerifyError(null);
    setVerifyResult(null);

    try {
      const res = await fetch(withBasePath('/api/otp/test-verify'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phone: phone.trim(),
          code: code.trim(),
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        data?: { verified?: boolean; verified_at?: string };
        error?: {
          code?: string;
          message?: string;
          remaining_attempts?: number;
        };
      } | null;

      if (!res.ok || !json?.data?.verified) {
        const errCode = json?.error?.code;
        const remaining = json?.error?.remaining_attempts;
        if (errCode === 'invalid_code' && remaining !== undefined) {
          setVerifyError(
            `Invalid code — ${remaining} ${remaining === 1 ? 'attempt' : 'attempts'} remaining`,
          );
        } else if (errCode === 'expired') {
          setVerifyError('Expired — request a new OTP code');
        } else if (errCode === 'not_found') {
          setVerifyError('No pending OTP found for this phone number');
        } else if (errCode === 'max_attempts_exceeded') {
          setVerifyError('Max attempts exceeded — request a new OTP code');
        } else {
          setVerifyError(
            json?.error?.message || `Verification failed (${res.status})`,
          );
        }
        return;
      }

      setVerifyResult({
        verifiedAt: json.data.verified_at || new Date().toISOString(),
      });
    } catch {
      setVerifyError('Network error while verifying OTP');
    } finally {
      setVerifying(false);
    }
  }

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <ShieldCheck className="size-4 text-primary" />
          Test OTP
        </CardTitle>
        <CardDescription>
          Send and verify a live WhatsApp one-time passcode using an approved
          template.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {loginTemplatePending && (
          <p className="text-xs text-muted-foreground rounded-md border border-border/60 bg-muted/30 px-3 py-2">
            <span className="font-medium text-foreground">login_template</span>{' '}
            is still pending approval — any approved template with a{' '}
            <code className="text-xs">{'{{1}}'}</code> variable can be selected
            for testing in the meantime.
          </p>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="otp-test-phone">Phone (E.164)</Label>
            <Input
              id="otp-test-phone"
              type="tel"
              placeholder="+919016750188"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="otp-test-template">Approved template</Label>
            <Select
              value={selectedTemplate}
              onValueChange={(val) => setSelectedTemplate(val ?? '')}
              disabled={approvedTemplates.length === 0}
            >
              <SelectTrigger id="otp-test-template">
                <SelectValue placeholder="No approved templates" />
              </SelectTrigger>
              <SelectContent>
                {approvedTemplates.map((tpl) => (
                  <SelectItem key={tpl.id} value={tpl.name}>
                    {tpl.name} ({tpl.category})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            onClick={handleSendOtp}
            disabled={sending || !phone.trim() || !selectedTemplate}
          >
            {sending ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Send className="size-4" />
            )}
            {sending ? 'Sending...' : 'Send OTP'}
          </Button>

          {sendResult && (
            <span className="inline-flex items-center gap-1.5 text-xs text-emerald-400">
              <CheckCircle2 className="size-3.5 shrink-0" />
              Sent to {sendResult.phone} · expires{' '}
              {sendResult.expiresAt
                ? new Date(sendResult.expiresAt).toLocaleTimeString()
                : 'in 10m'}
            </span>
          )}

          {sendError && (
            <span className="inline-flex items-center gap-1.5 text-xs text-red-400">
              <AlertCircle className="size-3.5 shrink-0" />
              {sendError}
            </span>
          )}
        </div>

        <div className="border-t border-border/60 pt-4 space-y-3">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <div className="space-y-1.5 sm:w-52">
              <Label htmlFor="otp-test-code">Verification code</Label>
              <Input
                id="otp-test-code"
                inputMode="numeric"
                maxLength={8}
                placeholder="6-digit code"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
              />
            </div>
            <Button
              type="button"
              variant="secondary"
              onClick={handleVerifyOtp}
              disabled={verifying || !phone.trim() || code.trim().length < 4}
            >
              {verifying && <Loader2 className="size-4 animate-spin" />}
              {verifying ? 'Verifying...' : 'Verify OTP'}
            </Button>
          </div>

          {verifyResult && (
            <div className="flex items-center gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-400">
              <CheckCircle2 className="size-4 shrink-0" />
              <span>
                Verified at{' '}
                {new Date(verifyResult.verifiedAt).toLocaleTimeString()}
              </span>
            </div>
          )}

          {verifyError && (
            <div className="flex items-center gap-2 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
              <AlertCircle className="size-4 shrink-0" />
              <span>{verifyError}</span>
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
