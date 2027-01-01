import type { SupabaseClient } from '@supabase/supabase-js'
import type { AiConfig } from './types'
import { chunkText } from './chunk'
import { embedTexts, toVectorLiteral } from './embeddings'

// ============================================================
// Knowledge base: ingest (chunk + optionally embed) and hybrid
// retrieve (semantic when an embeddings key is present, topped up with
// lexical full-text search).
// ============================================================

export interface IngestResult {
  keywordOnly: boolean
  embedError: unknown
}

const CHUNK_DELETE_BATCH = 100
const KNOWLEDGE_PRESENCE_TTL_MS = 60_000

const knowledgePresenceCache = new Map<
  string,
  { hasChunks: boolean; expiresAt: number }
>()

/** Clear cached knowledge-base presence (all accounts, or a single accountId). */
export function clearKnowledgePresenceCache(accountId?: string): void {
  if (accountId) {
    knowledgePresenceCache.delete(accountId)
  } else {
    knowledgePresenceCache.clear()
  }
}

interface MatchRow {
  id: string
  content: string
}

/**
 * (Re)build the chunks for one document. Re-chunks the content and —
 * when the account has an embeddings key — embeds each chunk. Runs under
 * whatever client the caller passes (service-role for ingest routes).
 */
export async function ingestDocument(
  db: SupabaseClient,
  accountId: string,
  config: Pick<AiConfig, 'embeddingsApiKey'>,
  documentId: string,
  content: string,
): Promise<IngestResult> {
  const chunks = chunkText(content)

  // Embed if a key is set, but DON'T let an embedding failure stop the
  // chunks from being stored: a failed embed must still leave the
  // document searchable lexically.
  let embeddings: number[][] | null = null
  let embedError: unknown = null
  if (config.embeddingsApiKey && chunks.length > 0) {
    try {
      embeddings = await embedTexts(config.embeddingsApiKey, chunks)
    } catch (err) {
      embedError = err
    }
  }

  const { data: previousChunks, error: listErr } = await db
    .from('ai_knowledge_chunks')
    .select('id')
    .eq('document_id', documentId)
  if (listErr) throw listErr

  if (chunks.length > 0) {
    const rows = chunks.map((content, i) => ({
      document_id: documentId,
      account_id: accountId,
      chunk_index: i,
      content,
      embedding: embeddings ? toVectorLiteral(embeddings[i]) : null,
    }))
    const { error: insErr } = await db.from('ai_knowledge_chunks').insert(rows)
    if (insErr) throw insErr
  }

  const previousIds = (previousChunks ?? []).map((row: { id: string }) => row.id)
  for (let i = 0; i < previousIds.length; i += CHUNK_DELETE_BATCH) {
    const { error: delErr } = await db
      .from('ai_knowledge_chunks')
      .delete()
      .in('id', previousIds.slice(i, i + CHUNK_DELETE_BATCH))
    if (delErr) throw delErr
  }

  clearKnowledgePresenceCache(accountId)

  return { keywordOnly: embedError !== null, embedError }
}

/**
 * Retrieve up to `k` knowledge excerpts relevant to `queryText`.
 *
 * Semantic-primary when an embeddings key is configured (embed the
 * query → cosine-nearest chunks), then topped up with lexical full-text
 * matches to fill `k`. Lexical-only when there's no key. Best-effort:
 * any failure (no KB, embedding error, RPC error) degrades to fewer or
 * zero results and never throws into the draft / auto-reply path.
 */
export async function retrieveKnowledge(
  db: SupabaseClient,
  accountId: string,
  config: Pick<AiConfig, 'embeddingsApiKey'>,
  queryText: string,
  k = 5,
): Promise<string[]> {
  const query = queryText.trim()
  if (!query || k <= 0) return []

  // Skip everything when the account has no knowledge base — otherwise
  // every draft / auto-reply would pay for a query embedding + two RPCs
  // just to get []. One cheap indexed COUNT (head, no rows) instead of a
  // paid embeddings call on the hot path, cached for 60s outside tests.
  const bypassCache =
    process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST)
  if (!bypassCache) {
    const cached = knowledgePresenceCache.get(accountId)
    if (cached && cached.expiresAt > Date.now()) {
      if (!cached.hasChunks) return []
    } else {
      try {
        const { count, error } = await db
          .from('ai_knowledge_chunks')
          .select('id', { count: 'exact', head: true })
          .eq('account_id', accountId)
        if (error) return []
        const hasChunks = Boolean(count)
        knowledgePresenceCache.set(accountId, {
          hasChunks,
          expiresAt: Date.now() + KNOWLEDGE_PRESENCE_TTL_MS,
        })
        if (!hasChunks) return []
      } catch {
        return []
      }
    }
  } else {
    try {
      const { count, error } = await db
        .from('ai_knowledge_chunks')
        .select('id', { count: 'exact', head: true })
        .eq('account_id', accountId)
      if (error || !count) return []
    } catch {
      return []
    }
  }

  const runFts = async (): Promise<MatchRow[]> => {
    try {
      const { data, error } = await db.rpc('match_ai_knowledge_fts', {
        p_account_id: accountId,
        p_query: query,
        p_match_count: k,
      })
      if (!error && Array.isArray(data)) return data as MatchRow[]
    } catch (err) {
      console.error('[ai knowledge] lexical retrieval failed:', err)
    }
    return []
  }

  const picked = new Map<string, string>() // id → content, preserves order

  if (config.embeddingsApiKey) {
    const apiKey = config.embeddingsApiKey
    const runSemantic = async (): Promise<MatchRow[]> => {
      try {
        const [queryEmbedding] = await embedTexts(apiKey, [query])
        if (queryEmbedding) {
          const { data, error } = await db.rpc('match_ai_knowledge_semantic', {
            p_account_id: accountId,
            p_query_embedding: toVectorLiteral(queryEmbedding),
            p_match_count: k,
          })
          if (!error && Array.isArray(data)) return data as MatchRow[]
        }
      } catch (err) {
        console.error('[ai knowledge] semantic retrieval failed, falling back to FTS:', err)
      }
      return []
    }

    const [semanticRows, ftsRows] = await Promise.all([runSemantic(), runFts()])
    for (const row of semanticRows) picked.set(row.id, row.content)
    for (const row of ftsRows) {
      if (picked.size >= k) break
      if (!picked.has(row.id)) picked.set(row.id, row.content)
    }
  } else {
    const ftsRows = await runFts()
    for (const row of ftsRows) {
      if (picked.size >= k) break
      if (!picked.has(row.id)) picked.set(row.id, row.content)
    }
  }

  return Array.from(picked.values()).slice(0, k)
}
