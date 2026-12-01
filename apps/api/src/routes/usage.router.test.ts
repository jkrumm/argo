import { describe, expect, it } from 'bun:test'
import { fakeUsageSource } from '../ports/fakes.js'
import { getJson } from '../test/handle.js'
import type { Logger } from '../ports/deps.js'
import type { GatewayCacheRow, GatewayIuRow, GatewayPickRow, UsageWindow } from '../ports/usage.js'

// GET /usage/router on a fake source (no database): the window the reads get, the picks, the IU causes and the
// cache rows as the use case folds them, and the degrade when gateway_picks is unreadable. The SQL is pinned in
// usage.router.server.test.ts.

const NOW = new Date('2026-09-01T12:00:00.000Z')
const WINDOW: UsageWindow = {
  fromIso: new Date(NOW.getTime() - 7 * 86_400_000).toISOString(),
  toIso: NOW.toISOString(),
}

const logger = (warnings: string[]): Logger => ({
  debug: () => undefined,
  info: () => undefined,
  error: () => undefined,
  warn: (message: string) => {
    warnings.push(message)
  },
})

const iu = (over: Partial<GatewayIuRow>): GatewayIuRow => ({
  day: '2026-08-30',
  claude: false,
  evalPurpose: false,
  routeFallback: false,
  reason: null,
  usd: 0,
  requests: 0,
  ...over,
})

const cache = (over: Partial<GatewayCacheRow>): GatewayCacheRow => ({
  caller: 'agw',
  target: 'me',
  requests: 0,
  input: 0,
  cacheRead: 0,
  cacheWrite: 0,
  ...over,
})

interface Router {
  picks: Array<{ day: string; target: string; reason: string; n: number }>
  iu: Array<{ day: string; cause: string; usd: number; requests: number }>
  cache: Array<{ caller: string; target: string; requests: number; hitRate: number | null }>
  picksAvailable: boolean
  routeFallbackMeasured: boolean
  lastRequestAt: string | null
}

describe('GET /usage/router', () => {
  it('reads every table over the window of the range ending at the clock', async () => {
    const windows: Array<UsageWindow & { picksReadable?: boolean }> = []
    const picksReadable: boolean[] = []
    const { status } = await getJson<Router>('/usage/router?range=7d', {
      usage: fakeUsageSource({
        gatewayPicks: async (window) => {
          windows.push(window)
          return []
        },
        gatewayIuRows: async (query) => {
          windows.push(query)
          picksReadable.push(query.picksReadable)
          return []
        },
        gatewayCache: async (window) => {
          windows.push(window)
          return []
        },
      }),
      clock: () => NOW,
    })
    expect(status).toBe(200)
    expect(windows).toEqual([WINDOW, { ...WINDOW, picksReadable: true }, WINDOW])
    expect(picksReadable).toEqual([true])
  })

  it('shapes the picks: target from the picked pool, ordered by day, target and reason', async () => {
    const rows: GatewayPickRow[] = [
      { day: '2026-08-31', picked: 'iu-api', reason: 'claude-code', count: 2 },
      { day: '2026-08-30', picked: 'me', reason: 'bound', count: 1 },
      { day: '2026-08-30', picked: 'iu-api', reason: 'no-pool', count: 3 },
    ]
    const { body } = await getJson<Router>('/usage/router?range=7d', {
      usage: fakeUsageSource({ gatewayPicks: async () => rows }),
      clock: () => NOW,
    })
    expect(body.picks).toEqual([
      { day: '2026-08-30', target: 'iu-api', reason: 'no-pool', n: 3 },
      { day: '2026-08-30', target: 'me', reason: 'bound', n: 1 },
      { day: '2026-08-31', target: 'iu-api', reason: 'claude-code', n: 2 },
    ])
    expect(body.picksAvailable).toBe(true)
  })

  it('classifies each IU row by its cause and folds rows of one day and cause into one cell', async () => {
    const rows: GatewayIuRow[] = [
      iu({ day: '2026-08-30', claude: true, reason: 'no-pool', usd: 1.5, requests: 2 }),
      iu({ day: '2026-08-30', claude: true, reason: 'drained-retry', usd: 0.5, requests: 1 }),
      iu({ day: '2026-08-30', claude: false, usd: 4, requests: 5 }),
      iu({ day: '2026-08-30', claude: false, evalPurpose: true, usd: 0, requests: 1 }),
      iu({ day: '2026-08-30', claude: true, routeFallback: true, usd: 0.25, requests: 1 }),
      iu({ day: '2026-08-29', claude: true, reason: 'eval-claude-code', usd: 2, requests: 3 }),
    ]
    const { body } = await getJson<Router>('/usage/router?range=7d', {
      usage: fakeUsageSource({ gatewayIuRows: async () => rows }),
      clock: () => NOW,
    })
    expect(body.iu).toEqual([
      { day: '2026-08-29', cause: 'claude-code', usd: 2, requests: 3 },
      { day: '2026-08-30', cause: 'design', usd: 4, requests: 5 },
      { day: '2026-08-30', cause: 'eval', usd: 0, requests: 1 },
      { day: '2026-08-30', cause: 'credit-fallback', usd: 2, requests: 3 },
      { day: '2026-08-30', cause: 'route-fallback', usd: 0.25, requests: 1 },
    ])
  })

  it('reads gateway_picks only when the role can read it, and degrades without it: no picks, causes unverified, a warning', async () => {
    const warnings: string[] = []
    const picksCalls: UsageWindow[] = []
    const seen: boolean[] = []
    const { status, body } = await getJson<Router>('/usage/router?range=7d', {
      usage: fakeUsageSource({
        tableReadable: async (table) => table !== 'gateway_picks',
        gatewayPicks: async (window) => {
          picksCalls.push(window)
          return [{ day: '2026-08-30', picked: 'me', reason: 'bound', count: 1 }]
        },
        gatewayIuRows: async (query) => {
          seen.push(query.picksReadable)
          // Without the pick a Claude row reads by elimination: credit-fallback.
          return [iu({ day: '2026-08-30', claude: true, reason: null, usd: 3, requests: 2 })]
        },
      }),
      clock: () => NOW,
      log: logger(warnings),
    })
    expect(status).toBe(200)
    expect(picksCalls).toEqual([])
    expect(seen).toEqual([false])
    expect(body.picks).toEqual([])
    expect(body.picksAvailable).toBe(false)
    expect(body.iu).toEqual([{ day: '2026-08-30', cause: 'credit-fallback', usd: 3, requests: 2 }])
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('usage.gateway_picks')
  })

  it('ranks the cache rows by requests, then caller and target, with a null hit rate without input', async () => {
    const rows: GatewayCacheRow[] = [
      cache({ caller: 'hermes', target: 'me', requests: 2, input: 1, cacheRead: 1 }),
      cache({ caller: '(unset)', target: 'me', requests: 5 }),
      cache({
        caller: 'agw',
        target: 'iu-api',
        requests: 2,
        input: 10,
        cacheRead: 30,
        cacheWrite: 10,
      }),
    ]
    const { body } = await getJson<Router>('/usage/router?range=7d', {
      usage: fakeUsageSource({ gatewayCache: async () => rows }),
      clock: () => NOW,
    })
    expect(body.cache).toEqual([
      { caller: '(unset)', target: 'me', requests: 5, hitRate: null },
      { caller: 'agw', target: 'iu-api', requests: 2, hitRate: 0.6 },
      { caller: 'hermes', target: 'me', requests: 2, hitRate: 0.5 },
    ])
  })

  it('passes the route-fallback measurement and the newest request instant through', async () => {
    const { body } = await getJson<Router>('/usage/router?range=7d', {
      usage: fakeUsageSource({
        gatewayRouteFallbackMeasured: async () => true,
        gatewayLastRequest: async () => '2026-09-01T11:59:00.000Z',
      }),
      clock: () => NOW,
    })
    expect(body.routeFallbackMeasured).toBe(true)
    expect(body.lastRequestAt).toBe('2026-09-01T11:59:00.000Z')
  })

  it('answers 422 for a range outside the enum', async () => {
    expect((await getJson('/usage/router?range=1y')).status).toBe(422)
  })
})
