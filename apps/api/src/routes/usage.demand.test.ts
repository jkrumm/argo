import { describe, expect, it } from 'bun:test'
import { fakeUsageSource } from '../ports/fakes.js'
import { getJson } from '../test/handle.js'
import type { DemandKeyRow, DemandQuery } from '../ports/usage.js'

// GET /usage/demand on a fake source (no database): the query the use case hands the port, the per-key shaping
// (payers with no cost dropped, ranking), the fold past ?top, and the parameter validation. The SQL is pinned in
// usage.demand.server.test.ts.

const NOW = new Date('2026-09-01T12:00:00.000Z')
const DAY = 86_400_000
const EMPTY_PURPOSES = { prod: 0, eval: 0, verify: 0, other: 0 }

const key = (over: Partial<DemandKeyRow> & { key: string }): DemandKeyRow => ({
  usd: 0,
  fresh: 0,
  cacheRead: 0,
  requests: 0,
  runs: 0,
  byPurpose: { ...EMPTY_PURPOSES },
  byPayer: {},
  ...over,
})

const deps = (usage: Partial<Parameters<typeof fakeUsageSource>[0]>) => ({
  usage: fakeUsageSource(usage),
  clock: () => NOW,
})

describe('GET /usage/demand', () => {
  it('hands the port the window ending at the clock with the key, workflow, purpose and payer filters', async () => {
    const seen: DemandQuery[] = []
    const { status } = await getJson(
      '/usage/demand?range=30d&by=step&workflow=w1&purpose=verify&purpose=other&payer=iu-api&payer=me-credit',
      deps({
        demandRows: async (query) => {
          seen.push(query)
          return []
        },
      }),
    )
    expect(status).toBe(200)
    expect(seen).toEqual([
      {
        fromIso: new Date(NOW.getTime() - 30 * DAY).toISOString(),
        toIso: NOW.toISOString(),
        by: 'step',
        workflow: 'w1',
        purposes: ['verify', 'other'],
        payers: ['iu-api', 'me-credit'],
      },
    ])
  })

  it('keeps the non-zero payers of each key and ranks the keys by cost, then by key', async () => {
    const { body } = await getJson<{
      rows: Array<{ key: string; usd: number; byPayer: Record<string, number> }>
      totals: { usd: number; requests: number }
    }>(
      '/usage/demand?range=7d&by=workflow',
      deps({
        demandRows: async () => [
          key({ key: 'b', usd: 5, requests: 1, byPayer: { 'iu-api': 5, 'me-credit': 0 } }),
          key({ key: 'a', usd: 5, requests: 2, byPayer: { 'iu-api': 5 } }),
          key({ key: 'c', usd: 9, requests: 3, byPayer: { 'me-credit': 9 } }),
        ],
      }),
    )
    expect(body.rows.map((r) => r.key)).toEqual(['c', 'a', 'b'])
    expect(body.rows[2]?.byPayer).toEqual({ 'iu-api': 5 })
    expect(body.totals).toEqual({ usd: 19, requests: 6 })
  })

  it('folds the keys past ?top into one (other) row, keeps the unset buckets, and counts the tail runs over its keys', async () => {
    const tailKeys: string[][] = []
    const { body } = await getJson<{
      rows: Array<{
        key: string
        usd: number
        requests: number
        runs: number
        byPurpose: Record<string, number>
      }>
      totals: { usd: number; requests: number }
    }>(
      '/usage/demand?range=7d&by=workflow&top=2',
      deps({
        demandRows: async () => [
          key({ key: 'alpha', usd: 10, requests: 1 }),
          key({
            key: 'beta',
            usd: 6,
            requests: 2,
            byPurpose: { prod: 6, eval: 0, verify: 0, other: 0 },
          }),
          key({
            key: 'gamma',
            usd: 3,
            requests: 3,
            byPurpose: { prod: 3, eval: 0, verify: 0, other: 0 },
          }),
          key({ key: '(unset)', usd: 1, requests: 4 }),
        ],
        demandRuns: async (query) => {
          tailKeys.push(query.keys)
          return 7
        },
      }),
    )
    expect(tailKeys).toEqual([['beta', 'gamma']])
    expect(body.rows.map((r) => r.key)).toEqual(['alpha', '(unset)', '(other)'])
    expect(body.rows[2]).toMatchObject({ usd: 9, requests: 5, runs: 7, byPurpose: { prod: 9 } })
    expect(body.totals).toEqual({ usd: 20, requests: 10 })
  })

  it('leaves the fold out when the keys fit in ?top', async () => {
    const { body } = await getJson<{ rows: Array<{ key: string }> }>(
      '/usage/demand?range=7d&by=model&top=3',
      deps({
        demandRows: async () => [key({ key: 'm1', usd: 2 }), key({ key: 'm2', usd: 1 })],
        demandRuns: async () => {
          throw new Error('no tail, no run count')
        },
      }),
    )
    expect(body.rows.map((r) => r.key)).toEqual(['m1', 'm2'])
  })

  it('answers 422 for a top below 2, an unknown key or purpose, and an unknown payer', async () => {
    expect((await getJson('/usage/demand?top=1')).status).toBe(422)
    expect((await getJson('/usage/demand?by=owner')).status).toBe(422)
    expect((await getJson('/usage/demand?purpose=drift')).status).toBe(422)
    expect((await getJson('/usage/demand?payer=nobody')).status).toBe(422)
  })
})
