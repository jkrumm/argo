import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { createApp } from '../app.js'
import { createModelPick } from '../clients/modelpick.js'
import { FAKE_API_SECRET, fakeDeps } from '../ports/fakes.js'
import { log } from '../telemetry.js'

// DB-free: the route talks to a fake modelpick server on a loopback port (in `make check`).

type Seen = { method: string; path: string; auth: string | null }

let seen: Seen[] = []
let reply: () => Response = () => Response.json({ variants: [] })
let fake: ReturnType<typeof Bun.serve>

beforeAll(() => {
  fake = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(request) {
      seen.push({
        method: request.method,
        path: new URL(request.url).pathname,
        auth: request.headers.get('authorization'),
      })
      return reply()
    },
  })
})

afterAll(() => {
  void fake.stop(true)
})

beforeEach(() => {
  seen = []
  reply = () => Response.json({ variants: [] })
})

const appFor = (baseUrl = `http://127.0.0.1:${fake.port}`) =>
  createApp(fakeDeps({ modelpick: createModelPick({ baseUrl, log }) }))

const get = (path: string, headers: Record<string, string> = {}, app = appFor()) =>
  app.handle(new Request(`http://localhost${path}`, { headers }))

const bearer = { Authorization: `Bearer ${FAKE_API_SECRET}` }

describe('GET /models/efficiency', () => {
  it('401s without the Argo bearer, before reaching the service', async () => {
    const res = await get('/models/efficiency')
    expect(res.status).toBe(401)
    expect(seen).toHaveLength(0)
  })

  it('relays modelpick /api/efficiency without forwarding Argo’s bearer', async () => {
    reply = () => Response.json({ capturedAt: null, variants: [{ slug: 'a' }] })
    const res = await get('/models/efficiency', bearer)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ capturedAt: null, variants: [{ slug: 'a' }] })
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(seen).toEqual([{ method: 'GET', path: '/api/efficiency', auth: null }])
  })

  it('relays the coding field of every variant unchanged, and a response without it too', async () => {
    const coding = {
      score: 61.5,
      components: [
        { benchmark: 'cursorbench', score: 0.478, costPerTask: 1.2, tokensPerTask: 52000 },
        { benchmark: 'scicode', score: 0.31, costPerTask: null, tokensPerTask: null },
      ],
    }
    const withCoding = {
      variants: [
        { slug: 'a', coding },
        { slug: 'b', coding: null },
        { slug: 'c', coding: { score: null, components: [coding.components[0]] } },
      ],
    }
    reply = () => Response.json(withCoding)
    expect(await (await get('/models/efficiency', bearer)).json()).toEqual(withCoding)

    // A modelpick from before the contract has no `coding` key: nothing is added.
    const older = { variants: [{ slug: 'a', intelligence: 40 }] }
    reply = () => Response.json(older)
    const res = await get('/models/efficiency', bearer)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(older)
  })

  it('passes the service status through', async () => {
    reply = () => Response.json({ error: 'snapshot missing' }, { status: 500 })
    const res = await get('/models/efficiency', bearer)
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'snapshot missing' })
  })

  it('answers 503 when the service is down', async () => {
    const down = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('x') })
    const baseUrl = `http://127.0.0.1:${down.port}`
    await down.stop(true)
    const res = await get('/models/efficiency', bearer, appFor(baseUrl))
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({ error: 'models service unavailable' })
  })
})
