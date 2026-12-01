import { z } from 'zod'
import { tracedFetch } from '../lib/traced-fetch.js'

/**
 * The read side of email-gateway (repo ~/SourceRoot/email-gateway, §Topics of its README): mail grouped
 * into ranked topics. It holds the provider sessions; Argo holds no mail and no mail credential, only a
 * read-only bearer that opens `GET /api/topics` and `GET /api/topics/:id`.
 */

export const TopicSchema = z.object({
  id: z.string(),
  title: z.string(),
  summary: z.string(),
  organisation: z.string().nullable().describe('Sender organisation (domain or address)'),
  category: z.string().nullable(),
  importance: z.number().describe('0 (hidden by default) to 4'),
  needsMe: z.boolean(),
  state: z.enum(['open', 'closed']).describe('closed: no mail for 60 days'),
  firstAt: z.string().describe('ISO 8601'),
  lastAt: z.string().describe('ISO 8601'),
  messageCount: z.number().int(),
  accounts: z.array(z.string()),
})

export const TopicMessageSchema = z.object({
  key: z.string(),
  account: z.string(),
  direction: z.enum(['inbound', 'outbound']),
  fromAddress: z.string().nullable(),
  toAddresses: z.array(z.string()),
  subject: z.string().nullable(),
  date: z.string().describe('ISO 8601'),
  category: z.string().nullable(),
  priority: z.string().nullable(),
  actionRequired: z.boolean().nullable(),
  summary: z.string().nullable().describe('One-line summary; null until classified'),
  importance: z.number(),
})

const ListSchema = z.object({ rows: z.array(TopicSchema), nextCursor: z.string().nullable() })
const DetailSchema = z.object({ topic: TopicSchema, messages: z.array(TopicMessageSchema) })

const appUrl = z.string().describe("The original in email-gateway's own app")
export const TopicLinkSchema = TopicSchema.extend({ appUrl })
export const TopicMessageLinkSchema = TopicMessageSchema.extend({ appUrl })

export type TopicList = { rows: z.infer<typeof TopicLinkSchema>[]; nextCursor: string | null }
export type TopicDetail = {
  topic: z.infer<typeof TopicLinkSchema>
  messages: z.infer<typeof TopicMessageLinkSchema>[]
}

export type TopicFilters = {
  minImportance?: number | undefined
  needsMe?: boolean | undefined
  state?: 'open' | 'closed' | undefined
  limit?: number | undefined
  cursor?: string | undefined
}

/** Why a read failed, short enough to show: never the upstream's own error text. */
export type GatewayFailure =
  | 'not configured'
  | 'unreachable'
  | 'key rejected'
  | 'gateway error'
  | 'unexpected answer'

export class EmailGatewayError extends Error {
  constructor(readonly reason: GatewayFailure) {
    super(`email-gateway: ${reason}`)
    this.name = 'EmailGatewayError'
  }
}

export type EmailGateway = {
  /** `invalid-cursor`: the gateway refused the page cursor (the caller's input). */
  listTopics: (filters: TopicFilters) => Promise<TopicList | 'invalid-cursor'>
  /** `null`: no topic has this id. */
  getTopic: (id: string) => Promise<TopicDetail | null>
}

/**
 * A failed call as its span records it: the error's kind and a fixed message. Bun's connection errors
 * carry the full request URL, topic id and cursor included.
 */
export function recordableError(error: unknown): Error {
  const recorded = new Error('email-gateway fetch failed')
  recorded.name = error instanceof Error ? error.name : 'Error'
  return recorded
}

export type EmailGatewayConfig = {
  /** Origin of the gateway's mail host, no trailing slash. Empty: not configured. */
  baseUrl: string
  apiKey: string
  timeoutMs?: number
}

const TIMEOUT_MS = 15_000

async function parse<T>(res: Response, schema: z.ZodType<T>): Promise<T> {
  const body: unknown = await res.json().catch(() => undefined)
  const parsed = schema.safeParse(body)
  if (!res.ok || !parsed.success) throw new EmailGatewayError('unexpected answer')
  return parsed.data
}

export function createEmailGateway(config: EmailGatewayConfig): EmailGateway {
  const base = config.baseUrl.replace(/\/+$/, '')

  // `route` is the path as the span names it: no topic id, no query (mail stays out of telemetry).
  async function read(path: string, route: string): Promise<Response> {
    if (!base || !config.apiKey) throw new EmailGatewayError('not configured')
    let res: Response
    try {
      res = await tracedFetch(
        `${base}${path}`,
        { headers: { Authorization: `Bearer ${config.apiKey}` }, redirect: 'error' },
        {
          spanName: `email-gateway GET ${route}`,
          attributes: { 'url.full': `${base}${route}` },
          timeoutMs: config.timeoutMs ?? TIMEOUT_MS,
          sanitizeError: recordableError,
        },
      )
    } catch {
      throw new EmailGatewayError('unreachable')
    }
    if (res.status === 401 || res.status === 403) throw new EmailGatewayError('key rejected')
    if (res.status >= 500) throw new EmailGatewayError('gateway error')
    return res
  }

  const topicUrl = (id: string) => `${base}/app/topics/${encodeURIComponent(id)}`
  const messageUrl = (key: string) => `${base}/app/messages/${encodeURIComponent(key)}`

  return {
    async listTopics(filters) {
      const query = new URLSearchParams()
      if (filters.minImportance !== undefined)
        query.set('min_importance', String(filters.minImportance))
      if (filters.needsMe !== undefined) query.set('needs_me', filters.needsMe ? '1' : '0')
      if (filters.state) query.set('state', filters.state)
      if (filters.limit !== undefined) query.set('limit', String(filters.limit))
      if (filters.cursor) query.set('cursor', filters.cursor)
      const res = await read(`/api/topics?${query.toString()}`, '/api/topics')
      if (res.status === 400 && filters.cursor) return 'invalid-cursor'
      const list = await parse(res, ListSchema)
      return {
        rows: list.rows.map((topic) => ({ ...topic, appUrl: topicUrl(topic.id) })),
        nextCursor: list.nextCursor,
      }
    },

    async getTopic(id) {
      const res = await read(`/api/topics/${encodeURIComponent(id)}`, '/api/topics/:id')
      if (res.status === 404) return null
      const detail = await parse(res, DetailSchema)
      return {
        topic: { ...detail.topic, appUrl: topicUrl(detail.topic.id) },
        messages: detail.messages.map((m) => ({ ...m, appUrl: messageUrl(m.key) })),
      }
    },
  }
}
