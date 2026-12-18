import { NextResponse } from 'next/server';

import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { isUniqueViolation } from '@/lib/contacts/dedupe';
import {
  CONVERSATION_SELECT,
  normalizeConversation,
} from '@/lib/inbox/conversations';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST /api/contacts/[id]/conversation  (agent+)
 *
 * Find or create the single conversation for `(ctx.accountId, contactId)`
 * and return the normalized `Conversation` (with embedded contact + tags)
 * so the Inbox can open it immediately.
 */
export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await requireRole('agent');
    const { id: contactId } = await context.params;

    if (!UUID_RE.test(contactId)) {
      return NextResponse.json({ error: 'Invalid contact id' }, { status: 400 });
    }

    const { data: contact, error: contactErr } = await ctx.supabase
      .from('contacts')
      .select('id')
      .eq('id', contactId)
      .eq('account_id', ctx.accountId)
      .maybeSingle();

    if (contactErr) {
      console.error('[POST /api/contacts/[id]/conversation] contact lookup error:', contactErr);
      return NextResponse.json({ error: 'Failed to look up contact' }, { status: 500 });
    }
    if (!contact) {
      return NextResponse.json({ error: 'Contact not found' }, { status: 404 });
    }

    const { data: existingRows, error: findErr } = await ctx.supabase
      .from('conversations')
      .select(CONVERSATION_SELECT)
      .eq('account_id', ctx.accountId)
      .eq('contact_id', contactId)
      .order('created_at', { ascending: true })
      .limit(1);

    if (findErr) {
      console.error('[POST /api/contacts/[id]/conversation] lookup error:', findErr);
      return NextResponse.json({ error: 'Failed to resolve conversation' }, { status: 500 });
    }

    if (existingRows && existingRows.length > 0) {
      return NextResponse.json(
        { conversation: normalizeConversation(existingRows[0]) },
        { status: 200 },
      );
    }

    const { data: inserted, error: insertErr } = await ctx.supabase
      .from('conversations')
      .insert({
        account_id: ctx.accountId,
        user_id: ctx.userId,
        contact_id: contactId,
        status: 'open',
      })
      .select(CONVERSATION_SELECT)
      .single();

    if (insertErr || !inserted) {
      if (isUniqueViolation(insertErr)) {
        const { data: racedRows } = await ctx.supabase
          .from('conversations')
          .select(CONVERSATION_SELECT)
          .eq('account_id', ctx.accountId)
          .eq('contact_id', contactId)
          .order('created_at', { ascending: true })
          .limit(1);
        if (racedRows && racedRows.length > 0) {
          return NextResponse.json(
            { conversation: normalizeConversation(racedRows[0]) },
            { status: 200 },
          );
        }
      }
      console.error('[POST /api/contacts/[id]/conversation] insert error:', insertErr);
      return NextResponse.json({ error: 'Failed to create conversation' }, { status: 500 });
    }

    return NextResponse.json(
      { conversation: normalizeConversation(inserted) },
      { status: 201 },
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
