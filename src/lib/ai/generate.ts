import {
  AiError,
  type AiConfig,
  type AiUsage,
  type ChatMessage,
  type GenerateResult,
  type LeadCapturePayload,
} from './types'
import { HANDOFF_SENTINEL, aiRequestTimeoutMs } from './defaults'
import { generateOpenAi } from './providers/openai'
import { generateOpenAiCompatible } from './providers/openai-compatible'
import { generateAnthropic } from './providers/anthropic'

export interface GenerateArgs {
  config: AiConfig
  /** Fully-built system prompt (see `buildSystemPrompt`). */
  systemPrompt: string
  /** Recent conversation turns, oldest first. */
  messages: ChatMessage[]
}

/**
 * Generate the next reply from the account's configured provider.
 * Dispatches to the right adapter, then parses the handoff sentinel out
 * of the raw text. Throws `AiError` on any provider/network failure.
 */
export async function generateReply(args: GenerateArgs): Promise<GenerateResult> {
  const { config, systemPrompt, messages } = args
  const timeoutMs = aiRequestTimeoutMs()
  const providerArgs = {
    apiKey: config.apiKey,
    model: config.model,
    systemPrompt,
    messages,
    timeoutMs,
    baseUrl: config.baseUrl,
  }

  let result: { text: string; usage: AiUsage | null }
  switch (config.provider) {
    case 'openai':
      result = await generateOpenAi(providerArgs)
      break
    case 'openai_compatible':
      result = await generateOpenAiCompatible(providerArgs)
      break
    case 'anthropic':
      result = await generateAnthropic(providerArgs)
      break
    default:
      throw new AiError(`Unsupported AI provider: ${config.provider}`, {
        code: 'unsupported_provider',
        status: 400,
      })
  }

  return parseGeneration(result.text, result.usage)
}

const LEAD_JSON_SENTINEL_RE = /\[\[CREATE_LEAD:\s*(\{[\s\S]*?\})\s*\}?\s*\]\]?/g
const LEAD_FALLBACK_SENTINEL_RE = /\[\[CREATE_LEAD:[\s\S]*?(?:\]\]?|$)/g

function trimOptional(val: unknown, max: number): string | undefined {
  if (typeof val !== 'string') return undefined
  const trimmed = val.trim()
  return trimmed ? trimmed.slice(0, max) : undefined
}

function parseNumericBudget(raw: unknown): number {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw >= 0 ? raw : 0
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed || trimmed.startsWith('-')) return 0
    const withoutCommas = trimmed.replace(/,/g, '')
    const match = withoutCommas.match(/\d+(?:\.\d+)?/)
    if (!match) return 0
    const parsed = Number(match[0])
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0
  }
  return 0
}

function parseLeadAction(raw: unknown): 'new' | 'update' | undefined {
  if (typeof raw !== 'string') return undefined
  const normalized = raw.trim().toLowerCase()
  if (normalized === 'new' || normalized === 'update') return normalized
  return undefined
}

function parseLeadPayload(jsonRaw: string): LeadCapturePayload | null {
  try {
    const parsed = JSON.parse(jsonRaw.trim()) as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object') return null
    const title = trimOptional(parsed.title, 200)
    if (!title) return null

    const action = parseLeadAction(parsed.action)
    const value = parseNumericBudget(parsed.value)

    return {
      title,
      ...(action ? { action } : {}),
      value,
      ...(trimOptional(parsed.name, 120) ? { name: trimOptional(parsed.name, 120) } : {}),
      ...(trimOptional(parsed.email, 200) ? { email: trimOptional(parsed.email, 200) } : {}),
      ...(trimOptional(parsed.company, 120) ? { company: trimOptional(parsed.company, 120) } : {}),
      ...(trimOptional(parsed.notes, 1000) ? { notes: trimOptional(parsed.notes, 1000) } : {}),
    }
  } catch {
    return null
  }
}

/**
 * Split the raw model output into `{ text, handoff, lead?, usage }`.
 * Sentinels can appear alone or trailing a reply; either way we parse
 * them and strip the markers from the customer-facing text.
 */
export function parseGeneration(
  raw: string,
  usage: AiUsage | null = null,
): GenerateResult {
  let lead: LeadCapturePayload | null = null
  const withoutJsonLead = raw.replace(LEAD_JSON_SENTINEL_RE, (_match, jsonBody: string) => {
    if (!lead) {
      lead = parseLeadPayload(jsonBody)
    }
    return ''
  })
  const withoutLead = withoutJsonLead.replace(LEAD_FALLBACK_SENTINEL_RE, '')

  const handoff = withoutLead.includes(HANDOFF_SENTINEL)
  const text = withoutLead.split(HANDOFF_SENTINEL).join('').trim()
  return {
    text,
    handoff,
    ...(lead ? { lead } : {}),
    usage,
  }
}
