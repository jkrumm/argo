import { Elysia } from 'elysia'
import { z } from 'zod'
import {
  DigestSchema,
  MailCoreError,
  TopicMessageSchema,
  TopicSchema,
} from '../clients/mail-core.js'
import type { AppDeps } from '../ports/deps.js'
import { log } from '../telemetry.js'

/**
 * `/mail/*` — a read-only relay to the mail core's topics and triage digest (`clients/mail-core.ts`). Argo ranks,
 * groups and stores nothing; mail is private, so these requests are not traced (`lib/trace-filter.ts`).
 * A core that cannot be read answers 503 with a short reason, never its own error.
 */

const ErrorSchema = z.object({ error: z.string() })
const UnavailableSchema = z.object({ error: z.string(), reason: z.string() })

const unavailable = (error: unknown) => {
  if (!(error instanceof MailCoreError)) throw error
  log.warn('mail relay: the mail core could not be read', { reason: error.reason })
  return { error: 'mail core unavailable', reason: error.reason }
}

const ListQuerySchema = z.object({
  minImportance: z.coerce.number().int().min(0).max(4).optional(),
  needsMe: z.enum(['true', 'false']).optional(),
  state: z.enum(['open', 'closed']).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  cursor: z.string().max(20).optional(),
})

const DigestQuerySchema = z.object({ days: z.coerce.number().int().min(1).max(90).optional() })

export function createMailRoutes({ mail }: Pick<AppDeps, 'mail'>) {
  return new Elysia({ prefix: '/mail' })
    .get(
      '/topics',
      async ({ query, status }) => {
        try {
          const list = await mail.listTopics({
            ...query,
            needsMe: query.needsMe === undefined ? undefined : query.needsMe === 'true',
          })
          return list === 'invalid-cursor' ? status(400, { error: 'invalid cursor' }) : list
        } catch (error) {
          return status(503, unavailable(error))
        }
      },
      {
        query: ListQuerySchema,
        response: {
          200: z.object({ rows: z.array(TopicSchema), nextCursor: z.string().nullable() }),
          400: ErrorSchema,
          503: UnavailableSchema,
        },
        detail: {
          tags: ['Mail'],
          summary: 'List mail topics, ranked',
          description:
            "The owner's mail grouped into topics (one matter, whatever the subjects and senders, across every account), by importance and newest mail. Without `minImportance` only importance 1 and above is listed; `minImportance=0` adds newsletters, marketing and notifications. `needsMe=true` keeps the topics with a mail of the last 30 days that asks for the owner; `state=open` drops topics without mail for 60 days; `cursor` takes the `nextCursor` of the previous page. Read from the mail core; 503 with a `reason` when it cannot be read. Use GET /mail/topics/{id} for a topic's messages and GET /mail/digest for the tier counts.",
          security: [{ BearerAuth: [] }],
        },
      },
    )
    .get(
      '/topics/:id',
      async ({ params, status }) => {
        try {
          const detail = await mail.getTopic(params.id)
          return detail ?? status(404, { error: 'topic not found' })
        } catch (error) {
          return status(503, unavailable(error))
        }
      },
      {
        params: z.object({ id: z.string().min(1).max(200) }),
        response: {
          200: z.object({ topic: TopicSchema, messages: z.array(TopicMessageSchema) }),
          404: ErrorSchema,
          503: UnavailableSchema,
        },
        detail: {
          tags: ['Mail'],
          summary: 'Read one mail topic with its messages',
          description:
            'One topic and its messages, oldest first, each with sender, subject, date, triage tier and a one-line snippet (no bodies). 404 for an unknown id; 503 with a `reason` when the mail core cannot be read. The ids come from GET /mail/topics.',
          security: [{ BearerAuth: [] }],
        },
      },
    )
    .get(
      '/digest',
      async ({ query, status }) => {
        try {
          return await mail.digest(query.days ?? 7)
        } catch (error) {
          return status(503, unavailable(error))
        }
      },
      {
        query: DigestQuerySchema,
        response: { 200: DigestSchema, 503: UnavailableSchema },
        detail: {
          tags: ['Mail'],
          summary: 'Mail per triage tier, and how many topics need the owner',
          description:
            'The messages of the last `days` (1 to 90, default 7) per triage tier (`needsMe`, `worthReading`, `records`, `noise`) and the open topics with a mail in that window that asks for the owner. `needsMeCapped`: the core lists at most 20 such topics, so the count may be higher. 503 with a `reason` when the mail core cannot be read.',
          security: [{ BearerAuth: [] }],
        },
      },
    )
}
