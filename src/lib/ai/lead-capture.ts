import type { supabaseAdmin } from './admin-client'
import type { LeadCapturePayload } from './types'

export interface CaptureLeadArgs {
  accountId: string
  userId: string
  contactId: string
  conversationId: string
  lead: LeadCapturePayload
}

export interface OpenDealRow {
  id: string
  title: string
  value?: number | null
  notes?: string | null
  created_at?: string | null
}

const FILLER_WORDS = new Set([
  'service',
  'services',
  'project',
  'inquiry',
  'lead',
  'deal',
  'request',
  'quote',
  'proposal',
  'for',
  'the',
  'and',
  'of',
  'with',
  'a',
  'an',
])

function extractServiceTokens(title: string, company?: string): string[] {
  let core = title.trim()
  const suffixMatch = core.match(/^(.+?)\s+(?:-|–|\|)\s+.+$/)
  if (suffixMatch) {
    core = suffixMatch[1]
  }
  core = core.toLowerCase()
  if (company && company.trim()) {
    const escaped = company
      .trim()
      .toLowerCase()
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    core = core.replace(new RegExp(`\\b${escaped}\\b`, 'g'), ' ')
  }
  const words = core
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 0 && !FILLER_WORDS.has(w))
  return words
}

/**
 * Find an existing open deal on the conversation whose service core
 * matches `incomingTitle` (ignoring trailing company suffixes and
 * generic filler words).
 */
export function findMatchingOpenDeal(
  openDeals: OpenDealRow[],
  incomingTitle: string,
  company?: string,
): OpenDealRow | null {
  const incomingTokens = extractServiceTokens(incomingTitle, company)
  if (incomingTokens.length === 0) return null

  const incomingSet = new Set(incomingTokens)
  const incomingKey = incomingTokens.join(' ')

  for (const deal of openDeals) {
    const dealTokens = extractServiceTokens(deal.title, company)
    if (dealTokens.length === 0) continue

    if (dealTokens.join(' ') === incomingKey) {
      return deal
    }

    const dealSet = new Set(dealTokens)
    let overlap = 0
    for (const token of incomingSet) {
      if (dealSet.has(token)) overlap += 1
    }
    const minSize = Math.min(incomingSet.size, dealSet.size)
    if (overlap >= 1 && overlap / minSize >= 0.5) {
      return deal
    }
  }

  return null
}

/**
 * Best-effort CRM lead capture triggered when the auto-reply LLM emits
 * `[[CREATE_LEAD:...]]`.
 *
 * 1. Enriches blank contact fields (`name` if missing/phone-only, `email`,
 *    `company`) without overwriting existing human-entered values.
 * 2. Applies the account's `lead` tag (if one exists) without firing
 *    `tag_added` automations to avoid duplicate deals.
 * 3. Supports multiple distinct open deals per conversation: updates the
 *    matching service deal (or most recent open deal on `action: 'update'`),
 *    or inserts a new `open` Deal when a brand-new service is requested.
 *
 * Never throws — a CRM write error must never block the WhatsApp reply.
 */
export async function captureAiLead(
  db: ReturnType<typeof supabaseAdmin>,
  args: CaptureLeadArgs,
): Promise<{ dealCreated: boolean; dealUpdated?: boolean }> {
  const { accountId, userId, contactId, conversationId, lead } = args

  try {
    await enrichContactFromLead(db, accountId, contactId, lead)
    await applyLeadTagIfPresent(db, accountId, contactId)

    const { data: openDealsRaw } = await db
      .from('deals')
      .select('id, title, value, notes, created_at')
      .eq('account_id', accountId)
      .eq('conversation_id', conversationId)
      .eq('status', 'open')
      .order('created_at', { ascending: false })

    const openDeals = (openDealsRaw ?? []) as OpenDealRow[]
    const matchedDeal = findMatchingOpenDeal(openDeals, lead.title, lead.company)
    const targetDeal =
      matchedDeal ??
      (lead.action === 'update' && openDeals.length > 0 ? openDeals[0] : null)

    if (targetDeal) {
      const dealPatch: Record<string, unknown> = {}
      if (typeof lead.value === 'number' && Number.isFinite(lead.value) && lead.value > 0) {
        dealPatch.value = lead.value
      }
      if (lead.notes) {
        dealPatch.notes = lead.notes
      }
      if (Object.keys(dealPatch).length === 0) {
        return { dealCreated: false }
      }

      const { error: updateErr } = await db
        .from('deals')
        .update({ ...dealPatch, updated_at: new Date().toISOString() })
        .eq('id', targetDeal.id)
        .eq('account_id', accountId)

      if (updateErr) {
        console.warn('[ai lead-capture] deal update failed:', updateErr.message)
        return { dealCreated: false }
      }
      return { dealCreated: false, dealUpdated: true }
    }

    const { data: pipeline } = await db
      .from('pipelines')
      .select('id')
      .eq('account_id', accountId)
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle()

    if (!pipeline) {
      return { dealCreated: false }
    }

    const { data: stage } = await db
      .from('pipeline_stages')
      .select('id')
      .eq('pipeline_id', pipeline.id)
      .order('position', { ascending: true })
      .limit(1)
      .maybeSingle()

    if (!stage) {
      return { dealCreated: false }
    }

    const { data: acct } = await db
      .from('accounts')
      .select('default_currency')
      .eq('id', accountId)
      .maybeSingle()

    const { error: insertErr } = await db.from('deals').insert({
      account_id: accountId,
      user_id: userId,
      pipeline_id: pipeline.id,
      stage_id: stage.id,
      contact_id: contactId,
      conversation_id: conversationId,
      title: lead.title,
      value: lead.value ?? 0,
      currency: acct?.default_currency ?? 'USD',
      status: 'open',
      notes: lead.notes ?? null,
    })

    if (insertErr) {
      console.warn('[ai lead-capture] deal insert failed:', insertErr.message)
      return { dealCreated: false }
    }

    return { dealCreated: true }
  } catch (err) {
    console.warn('[ai lead-capture] failed:', err)
    return { dealCreated: false }
  }
}

async function enrichContactFromLead(
  db: ReturnType<typeof supabaseAdmin>,
  accountId: string,
  contactId: string,
  lead: LeadCapturePayload,
): Promise<void> {
  if (!lead.name && !lead.email && !lead.company) return

  const { data: contact } = await db
    .from('contacts')
    .select('name, phone, email, company')
    .eq('id', contactId)
    .eq('account_id', accountId)
    .maybeSingle()

  if (!contact) return

  const patch: Record<string, string> = {}
  const currentName = typeof contact.name === 'string' ? contact.name.trim() : ''
  const currentPhone = typeof contact.phone === 'string' ? contact.phone.trim() : ''
  if (lead.name && (!currentName || currentName === currentPhone)) {
    patch.name = lead.name
  }
  if (lead.email && !contact.email) {
    patch.email = lead.email
  }
  if (lead.company && !contact.company) {
    patch.company = lead.company
  }

  if (Object.keys(patch).length === 0) return

  await db
    .from('contacts')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('id', contactId)
    .eq('account_id', accountId)
}

async function applyLeadTagIfPresent(
  db: ReturnType<typeof supabaseAdmin>,
  accountId: string,
  contactId: string,
): Promise<void> {
  const { data: tag } = await db
    .from('tags')
    .select('id')
    .eq('account_id', accountId)
    .ilike('name', 'lead')
    .limit(1)
    .maybeSingle()

  if (!tag) return

  await db
    .from('contact_tags')
    .upsert(
      { contact_id: contactId, tag_id: tag.id },
      { onConflict: 'contact_id,tag_id', ignoreDuplicates: true },
    )
}
