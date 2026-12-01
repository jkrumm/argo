import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { Elysia } from 'elysia'
import {
  createEmailGateway,
  EmailGatewayError,
  recordableError,
  type EmailGateway,
} from '../clients/email-gateway.js'
import { env } from '../env.js'
import { authGuard } from '../lib/auth-guard.js'
import { createMailRoutes } from './mail.js'

// DB-free: a fake gateway client for the route, a fake gateway server on loopback for the client.

const topic = {
  id: 't-1',
  title: 'Loan offer',
  summary: 'The bank sent the offer and asks for two documents.',
  organisation: 'example.com',
  category: 'personal',
  importance: 4,
  needsMe: true,
  state: 'open' as const,
  firstAt: '2026-11-01T08:00:00.000Z',
  lastAt: '2026-11-20T08:00:00.000Z',
  messageCount: 1,
  accounts: ['proton'],
}

const message = {
  key: 'proton:<a@example.com>',
  account: 'proton',
  direction: 'inbound' as const,
  fromAddress: 'bank@example.com',
  toAddresses: ['me@example.com'],
  subject: 'Your offer',
  date: '2026-11-01T08:00:00.000Z',
  category: 'personal',
  priority: 'high',
  actionRequired: true,
  summary: 'The offer is attached.',
  importance: 4,
}

const bearer = { Authorization: `Bearer ${env.API_SECRET}` }

const appFor = (gateway: EmailGateway) => new Elysia().use(authGuard).use(createMailRoutes(gateway))

const get = (
  app: ReturnType<typeof appFor>,
  path: string,
  headers: Record<string, string> = bearer,
) => app.handle(new Request(`http://localhost${path}`, { headers }))

describe('/mail routes', () => {
  let calls: unknown[] = []
  const fake: EmailGateway = {
    listTopics: async (filters) => {
      calls.push(filters)
      return {
        rows: [{ ...topic, appUrl: 'https://mail.example.com/app/topics/t-1' }],
        nextCursor: null,
      }
    },
    getTopic: async (id) => {
      calls.push(id)
      return null
    },
  }
  const down: EmailGateway = {
    listTopics: async () => {
      throw new EmailGatewayError('unreachable')
    },
    getTopic: async () => {
      throw new EmailGatewayError('unreachable')
    },
  }

  beforeEach(() => {
    calls = []
  })

  it('401s without the Argo bearer, before reading the gateway', async () => {
    for (const path of ['/mail/topics', '/mail/topics/t-1']) {
      expect((await get(appFor(fake), path, {})).status).toBe(401)
    }
    expect(calls).toEqual([])
  })

  it('503s with a short reason when the gateway is unreachable', async () => {
    for (const path of ['/mail/topics', '/mail/topics/t-1']) {
      const res = await get(appFor(down), path)
      expect(res.status).toBe(503)
      expect(await res.json()).toEqual({ error: 'mail gateway unavailable', reason: 'unreachable' })
    }
  })

  it('passes the filters on and answers the topics', async () => {
    const res = await get(
      appFor(fake),
      '/mail/topics?minImportance=0&needsMe=true&state=open&limit=5',
    )
    expect(res.status).toBe(200)
    expect(((await res.json()) as { rows: unknown[] }).rows).toHaveLength(1)
    expect(calls).toEqual([{ minImportance: 0, needsMe: true, state: 'open', limit: 5 }])
  })

  it('404s an unknown topic', async () => {
    const res = await get(appFor(fake), '/mail/topics/nope')
    expect(res.status).toBe(404)
    expect(calls).toEqual(['nope'])
  })
})

const failure = async (read: Promise<unknown>) =>
  read.then(
    () => 'no failure',
    (error: unknown) => (error instanceof EmailGatewayError ? error.reason : 'other'),
  )

const emptyList = () => Response.json({ rows: [], nextCursor: null })

describe('email-gateway client', () => {
  type Seen = { url: string; auth: string | null }
  let seen: Seen[] = []
  let reply: () => Response = emptyList
  let server: ReturnType<typeof Bun.serve>
  const client = () =>
    createEmailGateway({ baseUrl: `http://127.0.0.1:${server.port}/`, apiKey: 'read-key' })

  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(request) {
        const url = new URL(request.url)
        seen.push({ url: url.pathname + url.search, auth: request.headers.get('authorization') })
        return reply()
      },
    })
  })
  afterAll(() => {
    void server.stop(true)
  })
  beforeEach(() => {
    seen = []
    reply = emptyList
  })

  it('sends its own key, never the Argo bearer, in the gateway query names', async () => {
    await client().listTopics({ minImportance: 0, needsMe: true, state: 'open', limit: 5 })
    expect(seen).toEqual([
      {
        url: '/api/topics?min_importance=0&needs_me=1&state=open&limit=5',
        auth: 'Bearer read-key',
      },
    ])
  })

  it('links every topic and message to the gateway app', async () => {
    reply = () => Response.json({ topic, messages: [message] })
    const detail = await client().getTopic('t-1')
    const origin = `http://127.0.0.1:${server.port}`
    expect(detail?.topic.appUrl).toBe(`${origin}/app/topics/t-1`)
    expect(detail?.messages[0]?.appUrl).toBe(
      `${origin}/app/messages/proton%3A%3Ca%40example.com%3E`,
    )
  })

  it('names why a read failed', async () => {
    reply = () => Response.json({ error: 'unauthorized' }, { status: 401 })
    expect(await failure(client().listTopics({}))).toBe('key rejected')
    reply = () => new Response('stack trace', { status: 500 })
    expect(await failure(client().listTopics({}))).toBe('gateway error')
    reply = () => new Response('<html></html>')
    expect(await failure(client().getTopic('t-1'))).toBe('unexpected answer')
    expect(await failure(createEmailGateway({ baseUrl: '', apiKey: '' }).listTopics({}))).toBe(
      'not configured',
    )
  })

  it('records a failed call without the URL it failed on', () => {
    const raw = new TypeError('Unable to connect: https://mail.example.com/api/topics/t-secret')
    const recorded = recordableError(Object.assign(raw, { path: raw.message }))
    expect(recorded.name).toBe('TypeError')
    expect(`${recorded.message} ${recorded.stack} ${JSON.stringify(recorded)}`).not.toContain(
      't-secret',
    )
  })

  it('reads a dead host as unreachable', async () => {
    const gone = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('x') })
    const baseUrl = `http://127.0.0.1:${gone.port}`
    await gone.stop(true)
    const dead = createEmailGateway({ baseUrl, apiKey: 'read-key' })
    expect(await failure(dead.listTopics({}))).toBe('unreachable')
  })

  it('reports a refused cursor as the caller’s input', async () => {
    reply = () => Response.json({ error: 'invalid_cursor' }, { status: 400 })
    expect(await client().listTopics({ cursor: 'x' })).toBe('invalid-cursor')
    expect(
      await client()
        .getTopic('t-1')
        .catch(() => 'threw'),
    ).toBe('threw')
  })
})
