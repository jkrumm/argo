import { describe, expect, it } from 'bun:test'
import { fakeUsageSource } from '../ports/fakes.js'
import { getJson } from '../test/handle.js'
import type { UsageSource } from '../ports/usage.js'

// GET /usage/pace on a fake source: the verdict band's reads and how each guarded table degrades. The
// arithmetic is pinned in lib/usage-pace.test.ts, the SQL in usage.pace.server.test.ts.

const NOW = new Date('2026-01-10T12:00:00.000Z')
const deps = (usage: Partial<UsageSource>) => ({ usage: fakeUsageSource(usage), clock: () => NOW })

interface Pace {
  asOf: string
  cutover: string
  verdict: string
  thin: boolean
  pools: Array<{
    account: string
    enabled: boolean
    note: string | null
    spentUsd: number
    cycle: { status: string }
  }>
  claudeOnIuUsd: number
  personalKey: { rolling30Usd: number; capUsd: number; state: string; fetchedAt: string | null }
}

const openCycle = {
  account: 'iu',
  cycleStart: '2026-01-01T00:00:00.000Z',
  cycleEnd: '2026-02-01T00:00:00.000Z',
  grantUsd: 200,
  closedAt: null,
  reconciledUsd: null,
  unspentUsd: null,
}

describe('GET /usage/pace', () => {
  it('answers no-pool as of the clock when the gateway wrote nothing and no cycle exists', async () => {
    const { status, body } = await getJson<Pace>('/usage/pace', deps({}))
    expect(status).toBe(200)
    expect(body.asOf).toBe(NOW.toISOString())
    expect(body.cutover).toBe(NOW.toISOString())
    expect(body.verdict).toBe('no-pool')
    expect(body.pools.map((p) => [p.account, p.enabled])).toEqual([
      ['iu', false],
      ['me', false],
      ['me2', false],
    ])
    expect(body.personalKey).toMatchObject({
      rolling30Usd: 0,
      capUsd: 500,
      state: 'ok',
      fetchedAt: null,
    })
  })

  it('reads the metered spend of a running cycle from its start to now', async () => {
    const seen: Array<[string, string, string]> = []
    const { body } = await getJson<Pace>(
      '/usage/pace',
      deps({
        gatewayCutover: async () => '2026-01-01T00:00:00.000Z',
        creditCycles: async () => [openCycle],
        meteredSpend: async (account, from, to) => {
          seen.push([account, from.toISOString(), to.toISOString()])
          return [{ day: '2026-01-05', usd: 12.5 }]
        },
      }),
    )
    expect(seen).toEqual([['iu', '2026-01-01T00:00:00.000Z', NOW.toISOString()]])
    expect(body.cutover).toBe('2026-01-01T00:00:00.000Z')
    const iu = body.pools.find((p) => p.account === 'iu')!
    expect(iu).toMatchObject({ enabled: true, spentUsd: 12.5 })
    expect(iu.cycle.status).toBe('open')
  })

  it('does not read cycles, reports or demand picks of a table the role cannot read', async () => {
    const calls: string[] = []
    const { status, body } = await getJson<Pace>(
      '/usage/pace',
      deps({
        tableReadable: async () => false,
        creditCycles: async () => {
          calls.push('creditCycles')
          return [openCycle]
        },
        reportedSpend: async () => {
          calls.push('reportedSpend')
          return { days: [], refreshedAt: null }
        },
        creditDemand: async (query) => {
          calls.push(`creditDemand picks=${query.picksReadable}`)
          return { productionUsd: 0, evalUsd: 0 }
        },
        claudeOnIuUsd: async (picksReadable) => {
          calls.push(`claudeOnIuUsd picks=${picksReadable}`)
          return 0
        },
      }),
    )
    expect(status).toBe(200)
    expect(calls).toEqual(['creditDemand picks=false', 'claudeOnIuUsd picks=false'])
    expect(body.pools.every((p) => !p.enabled)).toBe(true)
  })

  it('degrades to "no provider report" when the platform_cost read throws, and keeps the metered spend', async () => {
    const { status, body } = await getJson<Pace>(
      '/usage/pace',
      deps({
        creditCycles: async () => [openCycle],
        meteredSpend: async () => [{ day: '2026-01-05', usd: 7 }],
        reportedSpend: async () => {
          throw new Error('column cost_usd does not exist')
        },
      }),
    )
    expect(status).toBe(200)
    expect(body.pools.find((p) => p.account === 'iu')?.spentUsd).toBe(7)
  })

  it('degrades the personal key to its empty shape when the portal read throws', async () => {
    const { status, body } = await getJson<Pace>(
      '/usage/pace',
      deps({
        latestPortalDay: async () => {
          throw new Error('permission denied for table iu_portal_cost')
        },
      }),
    )
    expect(status).toBe(200)
    expect(body.personalKey).toMatchObject({
      rolling30Usd: 0,
      capUsd: 500,
      state: 'ok',
      fetchedAt: null,
    })
  })

  it('rounds the Claude-on-IU spend to four decimals', async () => {
    const { body } = await getJson<Pace>(
      '/usage/pace',
      deps({ claudeOnIuUsd: async () => 1.234567 }),
    )
    expect(body.claudeOnIuUsd).toBe(1.2346)
  })
})
