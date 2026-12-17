import { describe, it, expect, vi } from 'vitest'
import { captureAiLead } from './lead-capture'

interface MockTables {
  contacts?: Record<string, unknown> | null
  tags?: { id: string } | null
  deals_existing?: { id: string } | null
  pipelines?: { id: string } | null
  pipeline_stages?: { id: string } | null
  accounts?: { default_currency: string | null } | null
}

function makeMockDb(tables: MockTables) {
  const inserts: Array<{ table: string; payload: unknown }> = []
  const updates: Array<{ table: string; payload: unknown }> = []
  const upserts: Array<{ table: string; payload: unknown }> = []

  const db = {
    from(table: string) {
      const chain: Record<string, unknown> = {
        select() {
          return chain
        },
        eq() {
          return chain
        },
        ilike() {
          return chain
        },
        order() {
          return chain
        },
        limit() {
          return chain
        },
        async maybeSingle() {
          if (table === 'contacts') return { data: tables.contacts ?? null, error: null }
          if (table === 'tags') return { data: tables.tags ?? null, error: null }
          if (table === 'deals') return { data: tables.deals_existing ?? null, error: null }
          if (table === 'pipelines') return { data: tables.pipelines ?? null, error: null }
          if (table === 'pipeline_stages') return { data: tables.pipeline_stages ?? null, error: null }
          if (table === 'accounts') return { data: tables.accounts ?? null, error: null }
          return { data: null, error: null }
        },
        async insert(payload: unknown) {
          inserts.push({ table, payload })
          return { error: null }
        },
        update(payload: unknown) {
          updates.push({ table, payload })
          return chain
        },
        async upsert(payload: unknown) {
          upserts.push({ table, payload })
          return { error: null }
        },
      }
      return chain
    },
  }

  return {
    db: db as unknown as Parameters<typeof captureAiLead>[0],
    inserts,
    updates,
    upserts,
  }
}

describe('captureAiLead', () => {
  it('creates an open deal, enriches blank contact fields, and applies the lead tag', async () => {
    const { db, inserts, updates, upserts } = makeMockDb({
      contacts: { name: '+919016750188', phone: '+919016750188', email: null, company: null },
      tags: { id: 'tag-lead' },
      deals_existing: null,
      pipelines: { id: 'pipe-1' },
      pipeline_stages: { id: 'stage-1' },
      accounts: { default_currency: 'INR' },
    })

    const res = await captureAiLead(db, {
      accountId: 'acc-1',
      userId: 'user-1',
      contactId: 'contact-1',
      conversationId: 'conv-1',
      lead: {
        title: 'AI Automation - Shivam',
        value: 25000,
        name: 'Shivam',
        email: 'shivam@example.com',
        company: 'Biz Insights',
        notes: 'Interested in WhatsApp CRM',
      },
    })

    expect(res).toEqual({ dealCreated: true })
    expect(updates).toHaveLength(1)
    expect(updates[0].table).toBe('contacts')
    expect(updates[0].payload).toMatchObject({
      name: 'Shivam',
      email: 'shivam@example.com',
      company: 'Biz Insights',
    })
    expect(upserts).toEqual([
      { table: 'contact_tags', payload: { contact_id: 'contact-1', tag_id: 'tag-lead' } },
    ])
    expect(inserts).toEqual([
      {
        table: 'deals',
        payload: {
          account_id: 'acc-1',
          user_id: 'user-1',
          pipeline_id: 'pipe-1',
          stage_id: 'stage-1',
          contact_id: 'contact-1',
          conversation_id: 'conv-1',
          title: 'AI Automation - Shivam',
          value: 25000,
          currency: 'INR',
          status: 'open',
          notes: 'Interested in WhatsApp CRM',
        },
      },
    ])
  })

  it('updates an existing open deal value and notes instead of creating a duplicate', async () => {
    const { db, inserts, updates } = makeMockDb({
      deals_existing: { id: 'deal-existing' },
      pipelines: { id: 'pipe-1' },
      pipeline_stages: { id: 'stage-1' },
    })

    const res = await captureAiLead(db, {
      accountId: 'acc-1',
      userId: 'user-1',
      contactId: 'contact-1',
      conversationId: 'conv-1',
      lead: { title: 'Revised Deal', value: 5000, notes: 'Updated budget to 5000' },
    })

    expect(res).toEqual({ dealCreated: false, dealUpdated: true })
    expect(inserts).toHaveLength(0)
    expect(updates).toHaveLength(1)
    expect(updates[0].table).toBe('deals')
    expect(updates[0].payload).toMatchObject({
      value: 5000,
      notes: 'Updated budget to 5000',
    })
    expect(typeof (updates[0].payload as Record<string, unknown>).updated_at).toBe('string')
  })

  it('preserves existing deal value when a follow-up payload has value 0', async () => {
    const { db, inserts, updates } = makeMockDb({
      deals_existing: { id: 'deal-existing' },
      pipelines: { id: 'pipe-1' },
      pipeline_stages: { id: 'stage-1' },
    })

    const res = await captureAiLead(db, {
      accountId: 'acc-1',
      userId: 'user-1',
      contactId: 'contact-1',
      conversationId: 'conv-1',
      lead: { title: 'Follow-up', value: 0, notes: 'Added timeline details' },
    })

    expect(res).toEqual({ dealCreated: false, dealUpdated: true })
    expect(inserts).toHaveLength(0)
    expect(updates).toHaveLength(1)
    expect(updates[0].table).toBe('deals')
    expect(updates[0].payload).toMatchObject({ notes: 'Added timeline details' })
    expect((updates[0].payload as Record<string, unknown>).value).toBeUndefined()
  })

  it('skips updating or creating when an existing open deal has no new value or notes', async () => {
    const { db, inserts, updates } = makeMockDb({
      deals_existing: { id: 'deal-existing' },
      pipelines: { id: 'pipe-1' },
      pipeline_stages: { id: 'stage-1' },
    })

    const res = await captureAiLead(db, {
      accountId: 'acc-1',
      userId: 'user-1',
      contactId: 'contact-1',
      conversationId: 'conv-1',
      lead: { title: 'Duplicate Deal', value: 0 },
    })

    expect(res).toEqual({ dealCreated: false })
    expect(inserts).toHaveLength(0)
    expect(updates).toHaveLength(0)
  })

  it('does not overwrite existing non-phone contact fields', async () => {
    const { db, updates } = makeMockDb({
      contacts: {
        name: 'Existing Name',
        phone: '+919016750188',
        email: 'keep@example.com',
        company: 'Existing Co',
      },
      deals_existing: { id: 'deal-1' },
    })

    await captureAiLead(db, {
      accountId: 'acc-1',
      userId: 'user-1',
      contactId: 'contact-1',
      conversationId: 'conv-1',
      lead: {
        title: 'Test',
        name: 'New Name',
        email: 'new@example.com',
        company: 'New Co',
      },
    })

    expect(updates).toHaveLength(0)
  })

  it('never throws if the DB errors', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const badDb = {
      from() {
        throw new Error('db down')
      },
    } as unknown as Parameters<typeof captureAiLead>[0]

    const res = await captureAiLead(badDb, {
      accountId: 'acc-1',
      userId: 'user-1',
      contactId: 'contact-1',
      conversationId: 'conv-1',
      lead: { title: 'Test' },
    })

    expect(res).toEqual({ dealCreated: false })
    warnSpy.mockRestore()
  })
})
