import { describe, expect, it } from 'bun:test'
import { fakeUsageSource } from '../ports/fakes.js'
import { getJson } from '../test/handle.js'
import type { RhythmQuery, SplitQuery } from '../ports/usage.js'
import type { SplitCell } from '../lib/usage-split.js'

// GET /usage/split and /usage/rhythm on a fake source (no database): the scan window with its prior, the
// prior window's data-floor guard, the fold past ?top, the rhythm grid and the zone fallback. The SQL is pinned in
// usage.split.server.test.ts.

const NOW = new Date('2026-09-01T12:00:00.000Z')
const DAY = 86_400_000
const FLOOR = '2026-06-15T00:00:00Z'

const cell = (over: Partial<SplitCell> & Pick<SplitCell, 'key' | 'payer'>): SplitCell => ({
  cost: 0,
  fresh: 0,
  cacheRead: 0,
  output: 0,
  calls: 0,
  priorCost: 0,
  priorFresh: 0,
  ...over,
})

const deps = (usage: Parameters<typeof fakeUsageSource>[0]) => ({
  usage: fakeUsageSource(usage),
  clock: () => NOW,
})

describe('GET /usage/split', () => {
  it('scans from the start of the prior window and reports both windows', async () => {
    const seen: SplitQuery[] = []
    const { status, body } = await getJson<{
      window: { from: string; to: string }
      prior: { from: string; to: string } | null
    }>(
      '/usage/split?by=project&range=7d&payer=iu-api&project=argo',
      deps({
        splitCells: async (query) => {
          seen.push(query)
          return []
        },
      }),
    )
    const currentFrom = new Date(NOW.getTime() - 7 * DAY).toISOString()
    const priorFrom = new Date(NOW.getTime() - 14 * DAY).toISOString()
    expect(status).toBe(200)
    expect(seen).toEqual([
      {
        fromIso: priorFrom,
        currentFromIso: currentFrom,
        toIso: NOW.toISOString(),
        by: 'project',
        filters: { payer: ['iu-api'], project: ['argo'] },
      },
    ])
    expect(body.window).toEqual({ from: currentFrom, to: NOW.toISOString() })
    expect(body.prior).toEqual({ from: priorFrom, to: currentFrom })
  })

  it('drops the prior window when it reaches before the data floor: every prior reads null', async () => {
    const seen: SplitQuery[] = []
    const { body } = await getJson<{
      prior: null
      rows: Array<{ key: string; prior: null }>
    }>(
      '/usage/split?by=project&range=90d',
      deps({
        splitCells: async (query) => {
          seen.push(query)
          return [cell({ key: 'argo', payer: 'iu-sub', cost: 3, priorCost: 5 })]
        },
      }),
    )
    expect(seen[0]?.fromIso).toBe(FLOOR)
    expect(seen[0]?.currentFromIso).toBe(FLOOR)
    expect(body.prior).toBeNull()
    expect(body.rows.map((r) => [r.key, r.prior])).toEqual([['argo', null]])
  })

  it('has no prior for range=all and scans from the data floor', async () => {
    const seen: SplitQuery[] = []
    const { body } = await getJson<{ prior: null; window: { from: string } }>(
      '/usage/split?by=lane&range=all',
      deps({
        splitCells: async (query) => {
          seen.push(query)
          return []
        },
      }),
    )
    expect(seen[0]?.fromIso).toBe(FLOOR)
    expect(body.prior).toBeNull()
    expect(body.window.from).toBe(FLOOR)
  })

  it('folds the keys past ?top into one (other) row, drops keys with no cost, and keeps the totals whole', async () => {
    const { body } = await getJson<{
      rows: Array<{ key: string; cost: number; payers: Array<{ payer: string; cost: number }> }>
      totals: Array<{ payer: string; cost: number }>
    }>(
      '/usage/split?by=project&range=7d&top=2&lens=cost',
      deps({
        splitCells: async () => [
          cell({ key: 'argo', payer: 'iu-sub', cost: 10, priorCost: 4 }),
          cell({ key: 'api', payer: 'iu-api', cost: 2 }),
          cell({ key: 'c', payer: 'iu-sub', cost: 5 }),
          cell({ key: 'zero', payer: 'iu-sub', cost: 0, fresh: 0 }),
        ],
      }),
    )
    expect(body.rows.map((r) => r.key)).toEqual(['argo', '(other)'])
    expect(body.rows[0]?.cost).toBe(10)
    expect(body.rows[1]?.cost).toBe(7)
    expect(body.totals.map((t) => [t.payer, t.cost])).toEqual([
      ['iu-sub', 15],
      ['iu-api', 2],
    ])
  })

  it('answers 422 for a top below 2, an unknown dimension, or an unknown lens', async () => {
    expect((await getJson('/usage/split?top=1')).status).toBe(422)
    expect((await getJson('/usage/split?by=owner')).status).toBe(422)
    expect((await getJson('/usage/split?lens=bytes')).status).toBe(422)
  })
})

describe('GET /usage/rhythm', () => {
  it('sums the metric into 168 cells, zero-filled, and echoes the zone the port was given', async () => {
    const seen: RhythmQuery[] = []
    const { status, body } = await getJson<{
      tz: string
      cells: Array<{ dow: number; hour: number; value: number }>
    }>(
      '/usage/rhythm?range=7d&metric=tokens',
      deps({
        rhythmCells: async (query) => {
          seen.push(query)
          return [{ dow: 0, hour: 9, value: 4.5 }]
        },
      }),
    )
    expect(status).toBe(200)
    expect(seen[0]).toMatchObject({ tz: 'Europe/Berlin', metric: 'tokens' })
    expect(body.tz).toBe('Europe/Berlin')
    expect(body.cells).toHaveLength(168)
    expect(body.cells[9]).toEqual({ dow: 0, hour: 9, value: 4.5 })
    expect(body.cells.filter((c) => c.value !== 0)).toHaveLength(1)
  })

  it('reads an unknown zone as UTC, before the port sees it', async () => {
    const seen: RhythmQuery[] = []
    const { body } = await getJson<{ tz: string }>(
      '/usage/rhythm?range=7d&tz=Mars/Olympus',
      deps({
        rhythmCells: async (query) => {
          seen.push(query)
          return []
        },
      }),
    )
    expect(seen[0]?.tz).toBe('UTC')
    expect(body.tz).toBe('UTC')
  })

  it('answers 422 for a metric outside the enum', async () => {
    expect((await getJson('/usage/rhythm?metric=bogus')).status).toBe(422)
  })
})
