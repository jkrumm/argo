import { Elysia } from 'elysia'
import { z } from 'zod'
import {
  createEmailGateway,
  EmailGatewayError,
  TopicLinkSchema,
  TopicMessageLinkSchema,
  type EmailGateway,
} from '../clients/email-gateway.js'
import { env } from '../env.js'
import { log } from '../telemetry.js'

/**
 * `/mail/*` — a read-only relay to email-gateway's topics (`clients/email-gateway.ts`). Argo ranks,
 * groups and stores nothing; mail is private, so these requests are not traced (`lib/trace-filter.ts`).
 * A gateway that cannot be read answers 503 with a short reason, never its own error.
 */

const ErrorSchema = z.object({ error: z.string() })
const UnavailableSchema = z.object({ error: z.string(), reason: z.string() })

const unavailable = (error: unknown) => {
  if (!(error instanceof EmailGatewayError)) throw error
  log.warn('mail relay: email-gateway could not be read', { reason: error.reason })
  return { error: 'mail gateway unavailable', reason: error.reason }
}

const ListQuerySchema = z.object({
  minImportance: z.coerce.number().int().min(0).max(4).optional(),
  needsMe: z.enum(['true', 'false']).optional(),
  state: z.enum(['open', 'closed']).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  cursor: z.string().max(500).optional(),
})

export function createMailRoutes(gateway: EmailGateway) {
  return new Elysia({ prefix: '/mail' })
    .get(
      '/topics',
      async ({ query, status }) => {
        try {
          const list = await gateway.listTopics({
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
          200: z.object({ rows: z.array(TopicLinkSchema), nextCursor: z.string().nullable() }),
          400: ErrorSchema,
          503: UnavailableSchema,
        },
        detail: {
          tags: ['Mail'],
          summary: 'List mail topics, ranked',
          description:
            "The owner's mail grouped into topics (one matter, whatever the subjects and senders), open before closed, then by importance and newest mail. Without `minImportance` only importance 1 and above is listed; `minImportance=0` adds newsletters, marketing and notifications. `needsMe=true` keeps the topics that ask for the owner; `state=open` drops topics without mail for 60 days; `cursor` takes the `nextCursor` of the previous page. Relayed from email-gateway; 503 with a `reason` when it cannot be read. Use GET /mail/topics/{id} for a topic's messages.",
          security: [{ BearerAuth: [] }],
        },
      },
    )
    .get(
      '/topics/:id',
      async ({ params, status }) => {
        try {
          const detail = await gateway.getTopic(params.id)
          return detail ?? status(404, { error: 'topic not found' })
        } catch (error) {
          return status(503, unavailable(error))
        }
      },
      {
        params: z.object({ id: z.string().min(1).max(200) }),
        response: {
          200: z.object({ topic: TopicLinkSchema, messages: z.array(TopicMessageLinkSchema) }),
          404: ErrorSchema,
          503: UnavailableSchema,
        },
        detail: {
          tags: ['Mail'],
          summary: 'Read one mail topic with its messages',
          description:
            'One topic and its messages, oldest first, each with sender, subject, date and one-line summary (no bodies: `appUrl` opens the original in email-gateway). 404 for an unknown id; 503 with a `reason` when email-gateway cannot be read. The ids come from GET /mail/topics.',
          security: [{ BearerAuth: [] }],
        },
      },
    )
}

export const mailRoutes = createMailRoutes(
  createEmailGateway({ baseUrl: env.EMAIL_GATEWAY_URL, apiKey: env.EMAIL_GATEWAY_API_KEY }),
)
