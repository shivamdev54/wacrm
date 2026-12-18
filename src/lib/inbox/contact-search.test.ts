import { describe, it, expect } from 'vitest';
import type { Contact, Conversation } from '@/types';
import {
  filterSearchableContacts,
  mergeConversationIntoList,
} from './contact-search';

function makeContact(overrides: Partial<Contact> = {}): Contact {
  return {
    id: 'contact-1',
    account_id: 'acc-1',
    user_id: 'user-1',
    phone: '+919016750188',
    name: 'Shivam Patel',
    company: 'Biz Insights',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function makeConv(overrides: Partial<Conversation> = {}): Conversation {
  return {
    id: 'conv-1',
    user_id: 'user-1',
    contact_id: 'contact-existing',
    status: 'open',
    unread_count: 0,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

describe('filterSearchableContacts', () => {
  const contacts: Contact[] = [
    makeContact({
      id: 'contact-existing',
      name: 'Existing Thread',
      phone: '+919876543210',
      company: 'Existing Co',
    }),
    makeContact({
      id: 'contact-2',
      name: 'Kunal Shah',
      phone: '+91 97243-35756',
      company: 'Acme Corp',
    }),
    makeContact({
      id: 'contact-3',
      name: 'Naitik Patel',
      phone: '+919601753896',
      company: 'TVD Labs',
    }),
  ];

  const existingConversations: Conversation[] = [
    makeConv({ id: 'conv-1', contact_id: 'contact-existing' }),
  ];

  it('excludes contacts that already have a conversation', () => {
    expect(
      filterSearchableContacts(contacts, existingConversations, 'Existing'),
    ).toEqual([]);
  });

  it('matches by name case-insensitively', () => {
    const res = filterSearchableContacts(contacts, existingConversations, 'kunal');
    expect(res.map((c) => c.id)).toEqual(['contact-2']);
  });

  it('matches by phone ignoring spaces, dashes, and +', () => {
    const res = filterSearchableContacts(
      contacts,
      existingConversations,
      '+91 97243 35756',
    );
    expect(res.map((c) => c.id)).toEqual(['contact-2']);

    const res2 = filterSearchableContacts(
      contacts,
      existingConversations,
      '9601753896',
    );
    expect(res2.map((c) => c.id)).toEqual(['contact-3']);
  });

  it('matches by company case-insensitively', () => {
    const res = filterSearchableContacts(contacts, existingConversations, 'tvd');
    expect(res.map((c) => c.id)).toEqual(['contact-3']);
  });

  it('returns empty array when query is blank', () => {
    expect(
      filterSearchableContacts(contacts, existingConversations, '   '),
    ).toEqual([]);
  });
});

describe('mergeConversationIntoList', () => {
  it('prepends a new conversation and avoids duplicates by id', () => {
    const c1 = makeConv({ id: 'conv-1', contact_id: 'c-1' });
    const c2 = makeConv({ id: 'conv-2', contact_id: 'c-2' });
    expect(mergeConversationIntoList([c1], c2).map((c) => c.id)).toEqual([
      'conv-2',
      'conv-1',
    ]);
    expect(mergeConversationIntoList([c1, c2], c2).map((c) => c.id)).toEqual([
      'conv-2',
      'conv-1',
    ]);
  });
});
