import { z } from 'zod'
import type { Config } from '../env.js'
import { tracedFetch } from '../lib/traced-fetch.js'

/**
 * The read side of the mail core (repo ~/SourceRoot/email-gateway, apps/mail-core README §Triage and §API): one
 * Postgres mirror of every mail account on this host's loopback port. It holds the provider sessions, the
 * triage and the topics; Argo holds no mail. Its credentials here are its own read bearer and, for the owner's
 * cleanup page alone (`createMailCleanup`), the core's `session` token, which executes batches.
 * The same core serves the Google calendar (`clients/google-calendar.ts`).
 */

export const TIERS = ['needs_me', 'worth_reading', 'records', 'noise'] as const
export const TierSchema = z.enum(TIERS)
export type Tier = z.infer<typeof TierSchema>

export const TopicSchema = z.object({
  id: z.string(),
  title: z.string(),
  summary: z.string().nullable().describe('null until the core has summarized the topic'),
  importance: z.number().describe('0 (hidden by default) to 4'),
  needsMe: z
    .boolean()
    .describe(
      'A mail of the last 30 days asks for the owner (the core lists at most 20 such topics)',
    ),
  state: z.enum(['open', 'closed']).describe('closed: no mail for 60 days'),
  firstAt: z.string().nullable().describe('ISO 8601'),
  lastAt: z.string().nullable().describe('ISO 8601'),
  messageCount: z.number().int(),
  accounts: z.array(z.string()).describe('The mailboxes the topic has mail in'),
})

export const TopicMessageSchema = z.object({
  id: z.string(),
  account: z.string(),
  direction: z
    .enum(['inbound', 'outbound'])
    .describe('outbound: sent from the owner’s own account'),
  from: z.string(),
  fromName: z.string().nullable(),
  to: z.array(z.string()),
  subject: z.string(),
  date: z.string().nullable().describe('ISO 8601'),
  tier: TierSchema.nullable().describe('null until triaged'),
  category: z.string().nullable(),
  snippet: z.string().nullable().describe('One-line summary or opening of the mail; no body'),
  hasAttachments: z.boolean(),
})

export const DigestSchema = z.object({
  days: z.number().int(),
  counts: z.object({
    needsMe: z.number().int(),
    worthReading: z.number().int(),
    records: z.number().int(),
    noise: z.number().int(),
  }),
  needsMeTopics: z
    .number()
    .int()
    .describe('Open topics with a mail in the window that asks for the owner'),
  needsMeCapped: z.boolean().describe('The core lists at most 20 such topics: there may be more'),
})

export type Topic = z.infer<typeof TopicSchema>
export type TopicMessage = z.infer<typeof TopicMessageSchema>
export type Digest = z.infer<typeof DigestSchema>
export type TopicList = { rows: Topic[]; nextCursor: string | null }
export type TopicDetail = { topic: Topic; messages: TopicMessage[] }

export type TopicFilters = {
  minImportance?: number | undefined
  needsMe?: boolean | undefined
  state?: 'open' | 'closed' | undefined
  limit?: number | undefined
  cursor?: string | undefined
}

/** Why a read failed, short enough to show: never the upstream's own error text. */
export type MailCoreFailure =
  | 'not configured'
  | 'unreachable'
  | 'key rejected'
  | 'core error'
  | 'unexpected answer'

export class MailCoreError extends Error {
  constructor(readonly reason: MailCoreFailure) {
    super(`mail core: ${reason}`)
    this.name = 'MailCoreError'
  }
}

export type MailCore = {
  /** `invalid-cursor`: the page cursor is not one this client handed out. */
  listTopics: (filters: TopicFilters) => Promise<TopicList | 'invalid-cursor'>
  /** `null`: no topic has this id. */
  getTopic: (id: string) => Promise<TopicDetail | null>
  digest: (days: number) => Promise<Digest>
}

/**
 * A failed call as its span records it: the error's kind and a fixed message. Bun's connection errors
 * carry the full request URL, topic id included.
 */
export function recordableError(error: unknown): Error {
  const recorded = new Error('mail core fetch failed')
  recorded.name = error instanceof Error ? error.name : 'Error'
  return recorded
}

export type MailCoreConfig = Pick<Config, 'MAIL_CORE_URL' | 'MAIL_CORE_TOKEN'> & {
  timeoutMs?: number
}

const TIMEOUT_MS = 15_000
/** The core's `/topics` takes at most 500; the mirror holds a few hundred open topics. */
const CORE_TOPIC_LIMIT = 500
/** The window in which a mail asking for the owner marks its topic `needsMe`: the core's classification window. */
const NEEDS_ME_DAYS = 30
/** The core's digest lists at most this many topics (apps/mail-core `TOPIC_LIMIT`). */
const DIGEST_TOPIC_CAP = 20
const DEFAULT_PAGE = 50

const CoreTopicSchema = z.object({
  id: z.number(),
  title: z.string(),
  summary: z.string().nullable(),
  state: z.enum(['open', 'closed']),
  importance: z.number(),
  firstDate: z.string().nullable(),
  lastDate: z.string().nullable(),
  messages: z.number(),
  accounts: z.array(z.string()),
})
const CoreListSchema = z.object({ topics: z.array(CoreTopicSchema) })
const CoreItemSchema = z.object({
  id: z.number(),
  account: z.string(),
  subject: z.string(),
  from: z.string(),
  fromName: z.string().nullable(),
  to: z.array(z.string()),
  date: z.string().nullable(),
  hasAttachments: z.boolean(),
  tier: TierSchema.nullable(),
  category: z.string().nullable(),
  snippet: z.string().nullable(),
})
const CoreDetailSchema = CoreTopicSchema.extend({ items: z.array(CoreItemSchema) })
const CoreDigestSchema = z.object({
  days: z.number(),
  counts: z.object({
    needs_me: z.number(),
    worth_reading: z.number(),
    records: z.number(),
    noise: z.number(),
  }),
  topics: z.array(z.object({ id: z.number(), needsMe: z.number() })),
})

async function parse<T>(res: Response, schema: z.ZodType<T>): Promise<T> {
  const body: unknown = await res.json().catch(() => undefined)
  const parsed = schema.safeParse(body)
  if (!res.ok || !parsed.success) throw new MailCoreError('unexpected answer')
  return parsed.data
}

const toTopic = (topic: z.infer<typeof CoreTopicSchema>, needsMe: boolean): Topic => ({
  id: String(topic.id),
  title: topic.title,
  summary: topic.summary,
  importance: topic.importance,
  needsMe,
  state: topic.state,
  firstAt: topic.firstDate,
  lastAt: topic.lastDate,
  messageCount: topic.messages,
  accounts: topic.accounts,
})

const toMessage = (item: z.infer<typeof CoreItemSchema>): TopicMessage => ({
  id: String(item.id),
  account: item.account,
  direction: item.from.toLowerCase() === item.account.toLowerCase() ? 'outbound' : 'inbound',
  from: item.from,
  fromName: item.fromName,
  to: item.to,
  subject: item.subject,
  date: item.date,
  tier: item.tier,
  category: item.category,
  snippet: item.snippet,
  hasAttachments: item.hasAttachments,
})

/** Oldest first; a mail without a date goes first. */
const byDate = (a: TopicMessage, b: TopicMessage) => (a.date ?? '').localeCompare(b.date ?? '')

/** What the cleanup proxy sends on; `path` is below the core's `/cleanup/` and already checked by the route. */
export type CleanupRequest = { method: string; path: string; search: string; body: string }
export type CleanupAnswer = { status: number; body: string; contentType: string }

export type MailCleanup = {
  /** False without the core's URL or the owner's session token. */
  configured: boolean
  /** The core's status and body as they are; throws `MailCoreError` when there is no usable answer. */
  forward: (request: CleanupRequest) => Promise<CleanupAnswer>
}

export type MailCleanupConfig = Pick<Config, 'MAIL_CORE_URL' | 'MAIL_CORE_SESSION_TOKEN'> & {
  timeoutMs?: number
}

const CLEANUP_TIMEOUT_MS = 20_000

/**
 * The write side the owner approves: the core's `/cleanup/*` under the `session` bearer. A redirect is an error
 * so the token goes to the core alone, and a body that holds the token never leaves this function.
 */
export function createMailCleanup(config: MailCleanupConfig): MailCleanup {
  const base = config.MAIL_CORE_URL.replace(/\/+$/, '')
  const token = config.MAIL_CORE_SESSION_TOKEN

  return {
    configured: base !== '' && token !== '',

    async forward({ method, path, search, body }) {
      if (!base || !token) throw new MailCoreError('not configured')
      let status: number
      let text: string
      let contentType: string
      try {
        const res = await tracedFetch(
          `${base}/cleanup/${path}${search}`,
          {
            method,
            headers: {
              Authorization: `Bearer ${token}`,
              // Only with a body: the core's JSON parser has nothing to read in an execute or dismiss.
              ...(body === '' ? {} : { 'Content-Type': 'application/json' }),
            },
            ...(body === '' ? {} : { body }),
            redirect: 'error',
          },
          {
            spanName: `mail-core ${method} /cleanup`,
            attributes: { 'url.full': `${base}/cleanup` },
            timeoutMs: config.timeoutMs ?? CLEANUP_TIMEOUT_MS,
            sanitizeError: recordableError,
          },
        )
        status = res.status
        contentType = res.headers.get('content-type') ?? 'application/json'
        text = await res.text()
      } catch {
        throw new MailCoreError('unreachable')
      }
      if (status === 401 || status === 403) throw new MailCoreError('key rejected')
      if (text.includes(token)) throw new MailCoreError('unexpected answer')
      return { status, body: text, contentType }
    },
  }
}

/** The page cursor is the offset into the ranked list: the core answers a topic list whole. */
function offsetOf(cursor: string | undefined): number | 'invalid' {
  if (cursor === undefined || cursor === '') return 0
  return /^\d{1,6}$/.test(cursor) ? Number(cursor) : 'invalid'
}

export function createMailCore(config: MailCoreConfig): MailCore {
  const base = config.MAIL_CORE_URL.replace(/\/+$/, '')

  // `route` is the path as the span names it: no topic id, no query (mail stays out of telemetry).
  async function read(path: string, route: string): Promise<Response> {
    if (!base || !config.MAIL_CORE_TOKEN) throw new MailCoreError('not configured')
    let res: Response
    try {
      res = await tracedFetch(
        `${base}${path}`,
        { headers: { Authorization: `Bearer ${config.MAIL_CORE_TOKEN}` }, redirect: 'error' },
        {
          spanName: `mail-core GET ${route}`,
          attributes: { 'url.full': `${base}${route}` },
          timeoutMs: config.timeoutMs ?? TIMEOUT_MS,
          sanitizeError: recordableError,
        },
      )
    } catch {
      throw new MailCoreError('unreachable')
    }
    if (res.status === 401 || res.status === 403) throw new MailCoreError('key rejected')
    if (res.status >= 500) throw new MailCoreError('core error')
    return res
  }

  async function readDigest(days: number): Promise<{ digest: Digest; needsMeIds: Set<number> }> {
    const core = await parse(await read(`/digest?days=${days}`, '/digest'), CoreDigestSchema)
    const needsMeIds = new Set(core.topics.filter((t) => t.needsMe > 0).map((t) => t.id))
    return {
      needsMeIds,
      digest: {
        days: core.days,
        counts: {
          needsMe: core.counts.needs_me,
          worthReading: core.counts.worth_reading,
          records: core.counts.records,
          noise: core.counts.noise,
        },
        needsMeTopics: needsMeIds.size,
        needsMeCapped: core.topics.length >= DIGEST_TOPIC_CAP,
      },
    }
  }

  return {
    async listTopics(filters) {
      const offset = offsetOf(filters.cursor)
      if (offset === 'invalid') return 'invalid-cursor'
      const query = new URLSearchParams({ limit: String(CORE_TOPIC_LIMIT) })
      if (filters.state) query.set('state', filters.state)
      const [list, { needsMeIds }] = await Promise.all([
        read(`/topics?${query.toString()}`, '/topics').then((res) => parse(res, CoreListSchema)),
        readDigest(NEEDS_ME_DAYS),
      ])
      const minImportance = filters.minImportance ?? 1
      const rows = list.topics
        .filter((topic) => topic.importance >= minImportance)
        .map((topic) => toTopic(topic, needsMeIds.has(topic.id)))
        .filter((topic) => filters.needsMe === undefined || topic.needsMe === filters.needsMe)
      const limit = filters.limit ?? DEFAULT_PAGE
      const page = rows.slice(offset, offset + limit)
      return {
        rows: page,
        nextCursor: offset + limit < rows.length ? String(offset + limit) : null,
      }
    },

    async getTopic(id) {
      if (!/^\d{1,12}$/.test(id)) return null
      const [res, { needsMeIds }] = await Promise.all([
        read(`/topics/${id}`, '/topics/:id'),
        readDigest(NEEDS_ME_DAYS),
      ])
      if (res.status === 404) return null
      const detail = await parse(res, CoreDetailSchema)
      return {
        topic: toTopic(detail, needsMeIds.has(detail.id)),
        messages: detail.items.map(toMessage).toSorted(byDate),
      }
    },

    async digest(days) {
      return (await readDigest(days)).digest
    },
  }
}
