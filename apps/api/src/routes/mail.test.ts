import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { Elysia } from 'elysia'
import { createMailCore, MailCoreError, recordableError } from '../clients/mail-core.js'
import { env } from '../env.js'
import { authGuard } from '../lib/auth-guard.js'
import { fakeMailCore } from '../ports/fakes.js'
import { createMailRoutes } from './mail.js'

// DB-free: a fake core client for the route, a fake mail core on loopback for the client.

const topic = {
  id: '7',
  title: 'Loan offer',
  summary: 'The bank sent the offer and asks for two documents.',
  importance: 4,
  needsMe: true,
  state: 'open' as const,
  firstAt: '2026-11-01T08:00:00.000Z',
  lastAt: '2026-11-20T08:00:00.000Z',
  messageCount: 1,
  accounts: ['me@example.com'],
}

const bearer = { Authorization: `Bearer ${env.API_SECRET}` }

const appFor = (mail: ReturnType<typeof fakeMailCore>) =>
  new Elysia().use(authGuard).use(createMailRoutes({ mail }))

const get = (
  app: ReturnType<typeof appFor>,
  path: string,
  headers: Record<string, string> = bearer,
) => app.handle(new Request(`http://localhost${path}`, { headers }))

describe('/mail routes', () => {
  const down = fakeMailCore({
    listTopics: async () => {
      throw new MailCoreError('unreachable')
    },
    getTopic: async () => {
      throw new MailCoreError('unreachable')
    },
    digest: async () => {
      throw new MailCoreError('unreachable')
    },
  })

  it('401s without the Argo bearer, before reading the core', async () => {
    const mail = fakeMailCore()
    for (const path of ['/mail/topics', '/mail/topics/7', '/mail/digest']) {
      expect((await get(appFor(mail), path, {})).status).toBe(401)
    }
    expect(mail.calls).toEqual([])
  })

  it('503s with a short reason when the core is unreachable', async () => {
    for (const path of ['/mail/topics', '/mail/topics/7', '/mail/digest']) {
      const res = await get(appFor(down), path)
      expect(res.status).toBe(503)
      expect(await res.json()).toEqual({ error: 'mail core unavailable', reason: 'unreachable' })
    }
  })

  it('passes the filters on and answers the topics', async () => {
    const mail = fakeMailCore({ listTopics: async () => ({ rows: [topic], nextCursor: '50' }) })
    const res = await get(
      appFor(mail),
      '/mail/topics?minImportance=0&needsMe=true&state=open&limit=5',
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ rows: [topic], nextCursor: '50' })
  })

  it('hands the filters to the core client', async () => {
    const mail = fakeMailCore()
    await get(appFor(mail), '/mail/topics?minImportance=0&needsMe=true&state=open&limit=5')
    expect(mail.calls).toEqual([
      ['listTopics', { minImportance: 0, needsMe: true, state: 'open', limit: 5 }],
    ])
  })

  it('400s a refused cursor', async () => {
    const mail = fakeMailCore({ listTopics: async () => 'invalid-cursor' })
    expect((await get(appFor(mail), '/mail/topics?cursor=x')).status).toBe(400)
  })

  it('404s an unknown topic', async () => {
    const mail = fakeMailCore()
    expect((await get(appFor(mail), '/mail/topics/99')).status).toBe(404)
    expect(mail.calls).toEqual([['getTopic', '99']])
  })

  it('answers the digest, a week by default', async () => {
    const mail = fakeMailCore()
    const res = await get(appFor(mail), '/mail/digest')
    expect(res.status).toBe(200)
    expect(((await res.json()) as { days: number }).days).toBe(7)
    await get(appFor(mail), '/mail/digest?days=30')
    expect(mail.calls).toEqual([
      ['digest', 7],
      ['digest', 30],
    ])
  })
})

const failure = async (read: Promise<unknown>) =>
  read.then(
    () => 'no failure',
    (error: unknown) => (error instanceof MailCoreError ? error.reason : 'other'),
  )

const coreTopic = (id: number, importance: number) => ({
  id,
  title: `Topic ${id}`,
  summary: null,
  state: 'open',
  importance,
  firstDate: '2026-11-01T08:00:00.000Z',
  lastDate: '2026-11-20T08:00:00.000Z',
  messages: 2,
  accounts: ['me@example.com'],
})

const coreDigest = {
  days: 30,
  counts: { needs_me: 3, worth_reading: 2, records: 5, noise: 40 },
  topics: [
    { id: 2, needsMe: 1, importance: 3, title: 't', summary: null, lastDate: null, accounts: [] },
  ],
}

const coreDetail = {
  ...coreTopic(2, 3),
  items: [
    {
      id: 21,
      account: 'me@example.com',
      subject: 'Re: offer',
      from: 'ME@example.com',
      fromName: null,
      to: ['bank@example.com'],
      date: '2026-11-20T08:00:00.000Z',
      hasAttachments: false,
      tier: 'records',
      category: null,
      snippet: null,
    },
    {
      id: 20,
      account: 'me@example.com',
      subject: 'Your offer',
      from: 'bank@example.com',
      fromName: 'The Bank',
      to: ['me@example.com'],
      date: '2026-11-01T08:00:00.000Z',
      hasAttachments: true,
      tier: 'needs_me',
      category: 'finance',
      snippet: 'The offer is attached.',
    },
  ],
  documents: [],
}

describe('mail core client', () => {
  type Seen = { url: string; auth: string | null }
  let seen: Seen[] = []
  let reply: (path: string) => Response
  let server: ReturnType<typeof Bun.serve>
  const routes = (path: string): Response => {
    if (path === '/topics') {
      return Response.json({ topics: [coreTopic(1, 0), coreTopic(2, 3), coreTopic(3, 1)] })
    }
    if (path === '/topics/2') return Response.json(coreDetail)
    if (path === '/digest') return Response.json(coreDigest)
    return new Response('nope', { status: 404 })
  }
  const client = () =>
    createMailCore({
      MAIL_CORE_URL: `http://127.0.0.1:${server.port}/`,
      MAIL_CORE_TOKEN: 'core-key',
    })

  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(request) {
        const url = new URL(request.url)
        seen.push({ url: url.pathname + url.search, auth: request.headers.get('authorization') })
        return reply(url.pathname)
      },
    })
  })
  afterAll(() => {
    void server.stop(true)
  })
  beforeEach(() => {
    seen = []
    reply = routes
  })

  it('sends its own bearer, never the Argo one', async () => {
    await client().listTopics({ state: 'open' })
    expect(seen).toEqual([
      { url: '/topics?limit=500&state=open', auth: 'Bearer core-key' },
      { url: '/digest?days=30', auth: 'Bearer core-key' },
    ])
  })

  it('hides importance 0 by default, marks the topics that need the owner and pages by offset', async () => {
    const all = await client().listTopics({})
    expect(all).not.toBe('invalid-cursor')
    expect(all === 'invalid-cursor' ? [] : all.rows.map((t) => [t.id, t.needsMe])).toEqual([
      ['2', true],
      ['3', false],
    ])
    const first = await client().listTopics({ minImportance: 0, limit: 2 })
    expect(first === 'invalid-cursor' ? null : first.nextCursor).toBe('2')
    const second = await client().listTopics({ minImportance: 0, limit: 2, cursor: '2' })
    expect(second === 'invalid-cursor' ? null : second.rows.map((t) => t.id)).toEqual(['3'])
    const needs = await client().listTopics({ needsMe: true })
    expect(needs === 'invalid-cursor' ? null : needs.rows.map((t) => t.id)).toEqual(['2'])
    expect(await client().listTopics({ cursor: 'x' })).toBe('invalid-cursor')
  })

  it('reads a topic oldest first with the direction and tier of each mail', async () => {
    const detail = await client().getTopic('2')
    expect(detail?.topic.needsMe).toBe(true)
    expect(detail?.messages.map((m) => [m.id, m.direction, m.tier])).toEqual([
      ['20', 'inbound', 'needs_me'],
      ['21', 'outbound', 'records'],
    ])
    expect(await client().getTopic('9')).toBeNull()
    expect(await client().getTopic('../health')).toBeNull()
  })

  it('maps the digest', async () => {
    expect(await client().digest(30)).toEqual({
      days: 30,
      counts: { needsMe: 3, worthReading: 2, records: 5, noise: 40 },
      needsMeTopics: 1,
      needsMeCapped: false,
    })
  })

  it('names why a read failed', async () => {
    reply = () => Response.json({ title: 'Unauthorized' }, { status: 401 })
    expect(await failure(client().listTopics({}))).toBe('key rejected')
    reply = () => new Response('stack trace', { status: 500 })
    expect(await failure(client().listTopics({}))).toBe('core error')
    reply = () => new Response('<html></html>')
    expect(await failure(client().digest(7))).toBe('unexpected answer')
    expect(
      await failure(createMailCore({ MAIL_CORE_URL: '', MAIL_CORE_TOKEN: '' }).listTopics({})),
    ).toBe('not configured')
  })

  it('records a failed call without the URL it failed on', () => {
    const raw = new TypeError('Unable to connect: http://127.0.0.1:7742/topics/777')
    const recorded = recordableError(Object.assign(raw, { path: raw.message }))
    expect(recorded.name).toBe('TypeError')
    expect(`${recorded.message} ${recorded.stack} ${JSON.stringify(recorded)}`).not.toContain('777')
  })

  it('reads a dead host as unreachable', async () => {
    const gone = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('x') })
    const url = `http://127.0.0.1:${gone.port}`
    await gone.stop(true)
    const dead = createMailCore({ MAIL_CORE_URL: url, MAIL_CORE_TOKEN: 'core-key' })
    expect(await failure(dead.listTopics({}))).toBe('unreachable')
  })
})
