import { describe, it, expect, vi } from 'vitest'
import { captureAiLead, findMatchingOpenDeal, type OpenDealRow } from './lead-capture'

interface MockTables {
  contacts?: Record<string, unknown> | null
  tags?: { id: string } | null
  open_deals?: OpenDealRow[]
  pipelines?: { id: string } | null
  pipeline_stages?: { id: string } | null
  accounts?: { default_currency: string | null } | null
}

function makeMockDb(tables: MockTables) {
  const inserts: Array<{ table: string; payload: unknown }> = []
  const updates: Array<{ table: string; payload: unknown; eqs: Record<string, unknown> }> = []
  const upserts: Array<{ table: string; payload: unknown }> = []

  const db = {
    from(table: string) {
      let currentUpdate: { table: string; payload: unknown; eqs: Record<string, unknown> } | null =
        null

      const chain: Record<string, unknown> = {
        select() {
          return chain
        },
        eq(col: string, val: unknown) {
          if (currentUpdate) {
            currentUpdate.eqs[col] = val
          }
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
        then(
          resolve: (value: { data: unknown; error: null }) => void,
          reject?: (err: unknown) => void,
        ) {
          try {
            if (currentUpdate) {
              resolve({ data: null, error: null })
              return
            }
            if (table === 'deals') {
              resolve({ data: tables.open_deals ?? [], error: null })
              return
            }
            resolve({ data: [], error: null })
          } catch (err) {
            if (reject) reject(err)
          }
        },
        async maybeSingle() {
          if (table === 'contacts') return { data: tables.contacts ?? null, error: null }
          if (table === 'tags') return { data: tables.tags ?? null, error: null }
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
          currentUpdate = { table, payload, eqs: {} }
          updates.push(currentUpdate)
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

describe('findMatchingOpenDeal', () => {
  const openDeals: OpenDealRow[] = [
    { id: 'deal-ad', title: 'Advertisement service - Acme Corp', value: 4500 },
    { id: 'deal-bot', title: 'AI chatbot service - Acme Corp', value: 6500 },
  ]

  it('matches same service even with different casing or trailing company suffix', () => {
    expect(findMatchingOpenDeal(openDeals, 'AI Chatbot Service', 'Acme Corp')?.id).toBe(
      'deal-bot',
    )
    expect(
      findMatchingOpenDeal(openDeals, 'Advertisement campaign - Acme Corp', 'Acme Corp')?.id,
    ).toBe('deal-ad')
  })

  it('returns null when incoming service is distinct', () => {
    expect(
      findMatchingOpenDeal(openDeals, 'SEO & Content Marketing - Acme Corp', 'Acme Corp'),
    ).toBeNull()
  })
})

describe('captureAiLead', () => {
  it('1. creates a new deal on first inquiry, enriches blank contact fields, and applies lead tag', async () => {
    const { db, inserts, updates, upserts } = makeMockDb({
      contacts: { name: '+919016750188', phone: '+919016750188', email: null, company: null },
      tags: { id: 'tag-lead' },
      open_deals: [],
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
        action: 'new',
        title: 'AI chatbot service - Acme Corp',
        value: 6500,
        name: 'Shivam',
        email: 'shivam@example.com',
        company: 'Acme Corp',
        notes: 'Interested in WhatsApp AI bot',
      },
    })

    expect(res).toEqual({ dealCreated: true })
    expect(updates).toHaveLength(1)
    expect(updates[0].table).toBe('contacts')
    expect(updates[0].payload).toMatchObject({
      name: 'Shivam',
      email: 'shivam@example.com',
      company: 'Acme Corp',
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
          title: 'AI chatbot service - Acme Corp',
          value: 6500,
          currency: 'INR',
          status: 'open',
          notes: 'Interested in WhatsApp AI bot',
        },
      },
    ])
  })

  it('2. updates matching deal when revising budget on the same service without creating a duplicate', async () => {
    const { db, inserts, updates } = makeMockDb({
      open_deals: [
        { id: 'deal-bot', title: 'AI chatbot service - Acme Corp', value: 5000 },
      ],
    })

    const res = await captureAiLead(db, {
      accountId: 'acc-1',
      userId: 'user-1',
      contactId: 'contact-1',
      conversationId: 'conv-1',
      lead: {
        action: 'update',
        title: 'AI chatbot service - Acme Corp',
        value: 6500,
        company: 'Acme Corp',
        notes: 'Revised budget to 6500',
      },
    })

    expect(res).toEqual({ dealCreated: false, dealUpdated: true })
    expect(inserts).toHaveLength(0)
    expect(updates).toHaveLength(1)
    expect(updates[0].eqs.id).toBe('deal-bot')
    expect(updates[0].payload).toMatchObject({
      value: 6500,
      notes: 'Revised budget to 6500',
    })
  })

  it('3. updates the most recent open deal on a vague revision with action: update', async () => {
    const { db, inserts, updates } = makeMockDb({
      open_deals: [
        { id: 'deal-recent', title: 'Advertisement service - Acme Corp', value: 4000 },
        { id: 'deal-older', title: 'AI chatbot service - Acme Corp', value: 6500 },
      ],
    })

    const res = await captureAiLead(db, {
      accountId: 'acc-1',
      userId: 'user-1',
      contactId: 'contact-1',
      conversationId: 'conv-1',
      lead: {
        action: 'update',
        title: 'Budget revision',
        value: 6500,
        notes: 'Customer said make my budget 6500',
      },
    })

    expect(res).toEqual({ dealCreated: false, dealUpdated: true })
    expect(inserts).toHaveLength(0)
    expect(updates).toHaveLength(1)
    expect(updates[0].eqs.id).toBe('deal-recent')
    expect(updates[0].payload).toMatchObject({
      value: 6500,
      notes: 'Customer said make my budget 6500',
    })
  })

  it('4. creates a second open deal when requesting a distinct service while leaving the first deal untouched', async () => {
    const { db, inserts, updates } = makeMockDb({
      open_deals: [
        { id: 'deal-bot', title: 'AI chatbot service - Acme Corp', value: 6500 },
      ],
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
        action: 'new',
        title: 'Advertisement service - Acme Corp',
        value: 4500,
        company: 'Acme Corp',
        notes: 'Also wants paid ads management',
      },
    })

    expect(res).toEqual({ dealCreated: true })
    expect(updates).toHaveLength(0)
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
          title: 'Advertisement service - Acme Corp',
          value: 4500,
          currency: 'INR',
          status: 'open',
          notes: 'Also wants paid ads management',
        },
      },
    ])
  })

  it('5. updates matching open deal instead of duplicating even when model emits action: new', async () => {
    const { db, inserts, updates } = makeMockDb({
      open_deals: [
        { id: 'deal-bot', title: 'AI chatbot service - Acme Corp', value: 6500 },
      ],
    })

    const res = await captureAiLead(db, {
      accountId: 'acc-1',
      userId: 'user-1',
      contactId: 'contact-1',
      conversationId: 'conv-1',
      lead: {
        action: 'new',
        title: 'AI Chatbot Service',
        value: 7000,
        notes: 'Expanded chatbot scope',
      },
    })

    expect(res).toEqual({ dealCreated: false, dealUpdated: true })
    expect(inserts).toHaveLength(0)
    expect(updates).toHaveLength(1)
    expect(updates[0].eqs.id).toBe('deal-bot')
    expect(updates[0].payload).toMatchObject({
      value: 7000,
      notes: 'Expanded chatbot scope',
    })
  })

  it('preserves existing deal value when a follow-up payload has value 0', async () => {
    const { db, inserts, updates } = makeMockDb({
      open_deals: [{ id: 'deal-bot', title: 'AI chatbot service', value: 6500 }],
    })

    const res = await captureAiLead(db, {
      accountId: 'acc-1',
      userId: 'user-1',
      contactId: 'contact-1',
      conversationId: 'conv-1',
      lead: {
        action: 'update',
        title: 'AI chatbot service',
        value: 0,
        notes: 'Added timeline details',
      },
    })

    expect(res).toEqual({ dealCreated: false, dealUpdated: true })
    expect(inserts).toHaveLength(0)
    expect(updates[0].payload).toMatchObject({ notes: 'Added timeline details' })
    expect((updates[0].payload as Record<string, unknown>).value).toBeUndefined()
  })

  it('does not overwrite existing non-phone contact fields', async () => {
    const { db, updates } = makeMockDb({
      contacts: {
        name: 'Existing Name',
        phone: '+919016750188',
        email: 'keep@example.com',
        company: 'Existing Co',
      },
      open_deals: [{ id: 'deal-1', title: 'Test', value: 100 }],
    })

    await captureAiLead(db, {
      accountId: 'acc-1',
      userId: 'user-1',
      contactId: 'contact-1',
      conversationId: 'conv-1',
      lead: {
        title: 'Test',
        value: 0,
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
