import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { createApp } from '../app.js'
import { createMailCleanup } from '../clients/mail-core.js'
import { FAKE_API_SECRET, fakeConfig, fakeDeps } from '../ports/fakes.js'
import { OWNER_KEY_HEADER } from './mail-cleanup.js'

// DB-free: the whole app in front of a fake mail core on loopback.

const SESSION_TOKEN = 'session-token-that-must-never-leave-the-server'
const OWNER_KEY = 'owner-key-held-by-the-browser'
const ORIGIN = 'http://localhost'

/** Every route the page calls, plus the two that only act on the owner's click. */
const ROUTES = [
  ['GET', 'report?kind=sender'],
  ['GET', 'new-senders?days=7'],
  ['GET', 'batches'],
  ['GET', 'batches/1'],
  ['GET', 'rules'],
  ['POST', 'proposals'],
  ['POST', 'batches/1/execute'],
  ['POST', 'batches/1/dismiss'],
  ['POST', 'rules'],
  ['PATCH', 'rules/1'],
  ['DELETE', 'rules/1'],
] as const

type Seen = { method: string; path: string; auth: string | null; type: string | null; body: string }
const seen: Seen[] = []
let reply: (request: Request) => Response = () => Response.json({ ok: true })
let core: ReturnType<typeof Bun.serve>

beforeAll(() => {
  core = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      const url = new URL(request.url)
      seen.push({
        method: request.method,
        path: url.pathname + url.search,
        auth: request.headers.get('authorization'),
        type: request.headers.get('content-type'),
        body: await request.text(),
      })
      return reply(request)
    },
  })
})
afterAll(() => core.stop(true))
beforeEach(() => {
  seen.length = 0
  reply = () => Response.json({ ok: true })
})

type Config = { baseUrl?: string; token?: string; ownerKey?: string }

function appFor({ baseUrl, token = SESSION_TOKEN, ownerKey = OWNER_KEY }: Config = {}) {
  const config = {
    ...fakeConfig(),
    MAIL_CORE_URL: baseUrl ?? `http://127.0.0.1:${core.port}`,
    MAIL_CORE_SESSION_TOKEN: token,
    MAIL_CLEANUP_OWNER_KEY: ownerKey,
  }
  return createApp(fakeDeps({ config, mailCleanup: createMailCleanup(config) }))
}

const bearer = { Authorization: `Bearer ${FAKE_API_SECRET}` }
const owner = { ...bearer, [OWNER_KEY_HEADER]: OWNER_KEY, 'sec-fetch-site': 'same-origin' }

function call(
  app: ReturnType<typeof appFor>,
  method: string,
  path: string,
  { headers = owner, body }: { headers?: Record<string, string>; body?: string } = {},
) {
  return app.handle(
    new Request(`${ORIGIN}/mail/cleanup/${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body }),
    }),
  )
}

describe('/mail/cleanup: who gets in', () => {
  it('401s without the Argo bearer, the owner key or not', async () => {
    const app = appFor()
    for (const [method, path] of ROUTES) {
      const res = await call(app, method, path, { headers: { [OWNER_KEY_HEADER]: OWNER_KEY } })
      expect(res.status).toBe(401)
    }
    expect(seen).toEqual([])
  })

  it('403s the bearer without the owner key on every cleanup route', async () => {
    const app = appFor()
    for (const [method, path] of ROUTES) {
      const res = await call(app, method, path, {
        headers: { ...bearer, 'sec-fetch-site': 'same-origin' },
      })
      expect([method, path, res.status]).toEqual([method, path, 403])
      expect(await res.json()).toEqual({ error: 'owner_key_required' })
    }
    expect(seen).toEqual([])
  })

  it('403s a wrong owner key on every cleanup route, the bearer itself included', async () => {
    const app = appFor()
    for (const wrong of ['not-the-key', `${OWNER_KEY}x`, FAKE_API_SECRET]) {
      for (const [method, path] of ROUTES) {
        const res = await call(app, method, path, {
          headers: { ...owner, [OWNER_KEY_HEADER]: wrong },
        })
        expect(res.status).toBe(403)
      }
    }
    expect(seen).toEqual([])
  })

  it('stays closed when no owner key is configured', async () => {
    const app = appFor({ ownerKey: '' })
    for (const key of ['', OWNER_KEY]) {
      const res = await call(app, 'GET', 'report', {
        headers: { ...bearer, [OWNER_KEY_HEADER]: key },
      })
      expect(res.status).toBe(403)
    }
    expect(seen).toEqual([])
  })

  it('503s without the session token', async () => {
    const res = await call(appFor({ token: '' }), 'GET', 'report')
    expect(res.status).toBe(503)
    expect(seen).toEqual([])
  })

  it('403s a cross-origin change, however it says so', async () => {
    const app = appFor()
    const key = { ...bearer, [OWNER_KEY_HEADER]: OWNER_KEY }
    const cross: Record<string, string>[] = [
      { ...key },
      { ...key, 'sec-fetch-site': 'cross-site', origin: 'https://evil.example' },
      { ...key, 'sec-fetch-site': 'same-site', origin: ORIGIN },
      { ...key, origin: 'https://evil.example' },
      { ...key, origin: 'null' },
    ]
    for (const headers of cross) {
      for (const [method, path] of ROUTES.filter(([method]) => method !== 'GET')) {
        const res = await call(app, method, path, { headers })
        expect(res.status).toBe(403)
      }
    }
    expect(seen).toEqual([])
  })

  it('takes a matching Origin from a client without Sec-Fetch-Site', async () => {
    const res = await call(appFor(), 'POST', 'batches/1/dismiss', {
      headers: { ...bearer, [OWNER_KEY_HEADER]: OWNER_KEY, origin: ORIGIN },
    })
    expect(res.status).toBe(200)
  })

  it('404s a path outside the pattern', async () => {
    const app = appFor()
    for (const path of ['report.json', 'batches/%2e%2f', 'batches//1', 'report/', '%20', 'a:b']) {
      const res = await call(app, 'GET', path)
      expect([path, res.status]).toEqual([path, 404])
    }
    expect(seen).toEqual([])
  })

  it('answers no other method', async () => {
    for (const method of ['PUT', 'HEAD']) {
      expect((await call(appFor(), method, 'report')).status).not.toBe(200)
    }
    expect(seen).toEqual([])
  })
})

describe('/mail/cleanup: what reaches the core', () => {
  it('forwards path, query and body under the session token', async () => {
    const app = appFor()
    await call(app, 'GET', 'report?kind=list&limit=5')
    const body = JSON.stringify({ account: 'me@example.com', kind: 'sender', key: 'a@b.example' })
    await call(app, 'POST', 'proposals', {
      headers: { ...owner, 'Content-Type': 'application/json' },
      body,
    })
    await call(app, 'POST', 'batches/7/execute')
    const auth = `Bearer ${SESSION_TOKEN}`
    expect(seen).toEqual([
      { method: 'GET', path: '/cleanup/report?kind=list&limit=5', auth, type: null, body: '' },
      { method: 'POST', path: '/cleanup/proposals', auth, type: 'application/json', body },
      { method: 'POST', path: '/cleanup/batches/7/execute', auth, type: null, body: '' },
    ])
  })

  it('answers the core’s status and body', async () => {
    reply = () => Response.json({ detail: 'The owner chose to keep this sender.' }, { status: 409 })
    const res = await call(appFor(), 'POST', 'proposals')
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ detail: 'The owner chose to keep this sender.' })
    expect(res.headers.get('cache-control')).toBe('no-store')
  })

  it('answers 502, never the core’s own 401 or 403, which would sign the browser out', async () => {
    for (const status of [401, 403]) {
      reply = () => Response.json({ detail: 'no' }, { status })
      expect((await call(appFor(), 'GET', 'report')).status).toBe(502)
    }
  })

  it('502s when the core is unreachable', async () => {
    const res = await call(appFor({ baseUrl: 'http://127.0.0.1:1' }), 'GET', 'report')
    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({
      error: 'mail_core_failed',
      detail: 'The mail core is not reachable.',
    })
  })

  it('follows no redirect', async () => {
    reply = () => new Response(null, { status: 302, headers: { location: '/elsewhere' } })
    expect((await call(appFor(), 'GET', 'report')).status).toBe(502)
    expect(seen).toHaveLength(1)
  })

  it('never puts the session token in a response', async () => {
    const answers = [
      () => Response.json({ ok: true }),
      // A core that echoes what it was sent.
      (request: Request) => Response.json({ got: request.headers.get('authorization') }),
      (request: Request) => new Response(request.headers.get('authorization'), { status: 500 }),
      () => Response.json({ detail: 'no' }, { status: 401 }),
    ]
    const apps = [appFor(), appFor({ baseUrl: 'http://127.0.0.1:1' })]
    for (const answer of answers) {
      reply = answer
      for (const app of apps) {
        for (const [method, path] of ROUTES) {
          const res = await call(app, method, path)
          const wire = `${await res.text()} ${JSON.stringify([...res.headers])}`
          expect(wire).not.toContain(SESSION_TOKEN)
        }
      }
    }
  })
})
