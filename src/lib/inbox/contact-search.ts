import type { Contact, Conversation } from '@/types';

function stripPhoneFormatting(value: string): string {
  return value.replace(/[\s\-()+]/g, '').toLowerCase();
}

/**
 * Filter candidate contacts to exclude anyone who already has a
 * conversation in `existingConversations`, and match `query` against
 * `name`, `phone` (ignoring spaces/dashes/parens/`+`), or `company`
 * case-insensitively.
 */
export function filterSearchableContacts(
  contacts: Contact[],
  existingConversations: Conversation[],
  query: string,
): Contact[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];

  const qPhone = stripPhoneFormatting(query);
  const existingContactIds = new Set(
    existingConversations.map((c) => c.contact_id),
  );

  return contacts.filter((contact) => {
    if (existingContactIds.has(contact.id)) return false;

    const name = contact.name?.toLowerCase() ?? '';
    const company = contact.company?.toLowerCase() ?? '';
    const phoneRaw = contact.phone?.toLowerCase() ?? '';
    const phoneCompact = stripPhoneFormatting(contact.phone ?? '');

    if (name.includes(q) || company.includes(q) || phoneRaw.includes(q)) {
      return true;
    }
    if (qPhone.length > 0 && phoneCompact.includes(qPhone)) {
      return true;
    }
    return false;
  });
}

/**
 * Insert or update `incoming` at the top of `conversations` without
 * creating duplicate rows for the same `id`.
 */
export function mergeConversationIntoList(
  conversations: Conversation[],
  incoming: Conversation,
): Conversation[] {
  const withoutExisting = conversations.filter((c) => c.id !== incoming.id);
  return [incoming, ...withoutExisting];
}
