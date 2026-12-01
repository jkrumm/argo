import { describe, expect, it } from 'bun:test'
import { createApp } from '../app.js'
import {
  FAKE_API_SECRET,
  fakeDeps,
  fakeFinance,
  fakeModelPick,
  fakePaperCli,
} from '../ports/fakes.js'
import type { PaperResult } from '../ports/relays.js'

// The three relays on in-memory ports: what the routes themselves decide (the guard, the body caps, the
// path allow-lists, the failure-to-status map) without a socket or a child process. What the adapters do
// to an upstream is in finance.test.ts, models.test.ts and paper.test.ts.

const bearer = { Authorization: `Bearer ${FAKE_API_SECRET}` }
const call = (app: ReturnType<typeof createApp>, path: string, init: RequestInit = {}) =>
  app.handle(
    new Request(`http://localhost${path}`, {
      ...init,
      headers: { ...bearer, ...(init.headers as Record<string, string> | undefined) },
    }),
  )

describe('/finance on a fake service', () => {
  it('401s every route without the bearer and never calls the service', async () => {
    const finance = fakeFinance()
    const app = createApp(fakeDeps({ finance }))
    for (const [method, path] of [
      ['GET', '/finance/status'],
      ['POST', '/finance/unlock'],
      ['POST', '/finance/lock'],
      ['POST', '/finance/sync'],
      ['GET', '/finance/sync-runs'],
      ['GET', '/finance/api/market/stream'],
      ['GET', '/finance/api/meta'],
      ['POST', '/finance/api/merchant-rules'],
    ] as const) {
      const res = await app.handle(new Request(`http://localhost${path}`, { method }))
      expect(res.status, path).toBe(401)
    }
    expect(finance.calls).toHaveLength(0)
  })

  it.each([
    [423, { error: 'locked' }],
    [401, { error: 'wrong key' }],
    [429, { error: 'too many wrong keys' }],
    [409, { error: 'sync already running' }],
    [503, { error: 'finance service unavailable' }],
  ])("passes the service's %d and its body through", async (status, body) => {
    const app = createApp(fakeDeps({ finance: fakeFinance(() => Response.json(body, { status })) }))
    for (const [method, path] of [
      ['GET', '/finance/status'],
      ['POST', '/finance/unlock'],
      ['POST', '/finance/sync'],
    ] as const) {
      const res = await call(app, path, { method })
      expect(res.status, path).toBe(status)
      expect(await res.json(), path).toEqual(body)
    }
  })

  it('hands the unlock body to the service verbatim and refuses one too large to be a key', async () => {
    const finance = fakeFinance(() => new Response(null, { status: 204 }))
    const app = createApp(fakeDeps({ finance }))
    const key = '{"key":"' + 'ab'.repeat(32) + '"}'
    expect((await call(app, '/finance/unlock', { method: 'POST', body: key })).status).toBe(204)
    expect(finance.calls).toEqual([{ method: 'unlock', args: [key] }])

    const res = await call(app, '/finance/unlock', { method: 'POST', body: 'x'.repeat(5000) })
    expect(res.status).toBe(413)
    expect(finance.calls).toHaveLength(1)
  })

  it('passes the query string of a read and refuses an encoded or dotted path', async () => {
    const finance = fakeFinance(() => Response.json([]))
    const app = createApp(fakeDeps({ finance }))
    expect((await call(app, '/finance/api/transactions?search=rent&limit=5')).status).toBe(200)
    expect(finance.calls).toEqual([
      { method: 'read', args: ['transactions', '?search=rent&limit=5'] },
    ])
    for (const path of ['/finance/api/a%2fb', '/finance/api/a%2e', '/finance/api/%2fmeta']) {
      expect((await call(app, path)).status, path).toBe(400)
    }
    expect(finance.calls).toHaveLength(1)
  })

  it('writes only the typed paths, within their body caps', async () => {
    const finance = fakeFinance(() => Response.json({ ok: true }))
    const app = createApp(fakeDeps({ finance }))
    const post = (path: string, body: string) => call(app, path, { method: 'POST', body })

    expect((await post('/finance/api/merchant-rules', '{"pattern":"x"}')).status).toBe(200)
    expect(finance.calls).toEqual([
      { method: 'write', args: ['/api/merchant-rules', '{"pattern":"x"}'] },
    ])
    expect((await post('/finance/api/transactions', '{}')).status).toBe(400)
    expect((await post('/finance/api/meta', '{}')).status).toBe(400)
    expect((await post('/finance/api/merchant-rules', 'x'.repeat(16 * 1024 + 1))).status).toBe(413)
    // A chart drawing is the one write with the larger cap.
    expect(
      (await post('/finance/api/chart/drawings/IE00BK5BQT80', 'x'.repeat(100 * 1024))).status,
    ).toBe(200)
    expect(
      (await post('/finance/api/chart/drawings/IE00BK5BQT80', 'x'.repeat(257 * 1024))).status,
    ).toBe(413)
    expect(finance.calls).toHaveLength(2)
  })

  it('relays the event stream as the service answers it', async () => {
    const finance = fakeFinance(
      () =>
        new Response('event: state\ndata: {}\n\n', {
          headers: { 'Content-Type': 'text/event-stream' },
        }),
    )
    const res = await call(createApp(fakeDeps({ finance })), '/finance/api/market/stream?symbols=a')
    expect(res.headers.get('content-type')).toBe('text/event-stream')
    expect(await res.text()).toBe('event: state\ndata: {}\n\n')
    expect(finance.calls.map((c) => c.method)).toEqual(['stream'])
  })
})

describe('/models on a fake service', () => {
  it('401s without the bearer and never calls the service', async () => {
    const modelpick = fakeModelPick()
    const res = await createApp(fakeDeps({ modelpick })).handle(
      new Request('http://localhost/models/efficiency'),
    )
    expect(res.status).toBe(401)
    expect(modelpick.calls).toBe(0)
  })

  it("passes the service's body and its 503 through", async () => {
    const up = fakeModelPick(() => Response.json({ variants: [] }))
    const ok = await call(createApp(fakeDeps({ modelpick: up })), '/models/efficiency')
    expect(ok.status).toBe(200)
    expect(await ok.json()).toEqual({ variants: [] })

    const down = fakeModelPick(() =>
      Response.json({ error: 'models service unavailable' }, { status: 503 }),
    )
    const res = await call(createApp(fakeDeps({ modelpick: down })), '/models/efficiency')
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({ error: 'models service unavailable' })
  })
})

describe('/paper on a fake CLI', () => {
  const failures: [string, PaperResult<unknown>, number][] = [
    ['a refusal of an action', { kind: 'refused', message: 'Nothing is pending', data: null }, 409],
    ['a timeout', { kind: 'timeout' }, 504],
    ['unreadable output', { kind: 'unparseable' }, 502],
    ['an unused exit code', { kind: 'failed', message: 'paper exited 137' }, 502],
    [
      'a core that is down',
      { kind: 'unavailable', message: 'the herdr core is not answering' },
      503,
    ],
  ]

  it.each(failures)('answers %s with %d', async (_name, result, status) => {
    const paper = fakePaperCli({ 'scan submit': result })
    const res = await call(createApp(fakeDeps({ paper })), '/paper/scan/submit', { method: 'POST' })
    expect(res.status).toBe(status)
    expect(await res.json()).toHaveProperty('error')
  })

  it('answers a refusal of a lookup with 404', async () => {
    const paper = fakePaperCli({
      'docs show': { kind: 'refused', message: 'No such document', data: null },
    })
    const res = await call(createApp(fakeDeps({ paper })), '/paper/docs/some-id')
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'No such document' })
  })

  it('401s without the bearer and runs no verb', async () => {
    const paper = fakePaperCli()
    const res = await createApp(fakeDeps({ paper })).handle(
      new Request('http://localhost/paper/scan/status'),
    )
    expect(res.status).toBe(401)
    expect(paper.calls).toHaveLength(0)
  })

  it('answers the typed data of a verb that succeeded', async () => {
    const paper = fakePaperCli({
      'scan status': { kind: 'ok', data: { ok: true, actions: [], pending: null } },
    })
    const res = await call(createApp(fakeDeps({ paper })), '/paper/scan/status')
    expect(res.status).toBe(200)
    expect(paper.calls).toEqual([['scan', 'status']])
  })
})
