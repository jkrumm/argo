import { describe, expect, it } from 'bun:test'
import { fakeUsageSource } from '../ports/fakes.js'
import type { TimeseriesQuery, TimeseriesRow, UsageSource } from '../ports/usage.js'
import { getJson } from '../test/handle.js'

// /usage/summary and /usage/timeseries on a fake source: what a request asks the port for, and how the
// rows it hands back become the bucket grid. The SQL is pinned in usage.timeseries.server.test.ts.

// After the data floor of the usage pages (lib/usage-query.ts), or every window would clip to it.
const NOW = new Date('2026-12-01T12:30:00.000Z')
const deps = (usage: Partial<UsageSource>) => ({ usage: fakeUsageSource(usage), clock: () => NOW })

interface Series {
  buckets: Array<{ bucket: string; groups: Record<string, number | null> }>
  groupKeys: string[]
}

const rowsOf = (rows: TimeseriesRow[]) => deps({ timeseries: async () => rows })

describe('GET /usage/summary', () => {
  it('returns the totals as the port counted them', async () => {
    const { status, body } = await getJson(
      '/usage/summary',
      deps({
        summary: async () => ({
          total: 7,
          bySource: [{ source: 'gateway', count: 7 }],
          maxTs: '2026-01-10 11:00:00+00',
        }),
      }),
    )
    expect(status).toBe(200)
    expect(body).toEqual({
      total: 7,
      bySource: [{ source: 'gateway', count: 7 }],
      maxTs: '2026-01-10 11:00:00+00',
    })
  })

  it('is an empty summary without records', async () => {
    expect((await getJson('/usage/summary', deps({}))).body).toEqual({
      total: 0,
      bySource: [],
      maxTs: null,
    })
  })
})

describe('GET /usage/timeseries', () => {
  it('reads the window that ends at the clock and passes the filters as lists', async () => {
    const seen: TimeseriesQuery[] = []
    await getJson(
      '/usage/timeseries?range=7d&metric=cost&sources=agw&machines=a&machines=b&iuKey=personal',
      deps({
        timeseries: async (query) => {
          seen.push(query)
          return []
        },
      }),
    )
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({
      toIso: NOW.toISOString(),
      grain: 'day',
      metric: 'cost',
      groupBy: 'none',
      filters: { sources: ['agw'], machines: ['a', 'b'], iuKey: ['personal'] },
    })
    expect(Date.parse(seen[0]!.toIso) - Date.parse(seen[0]!.fromIso)).toBe(7 * 86_400_000)
  })

  it('reads at most 30 days at hour grain', async () => {
    const seen: TimeseriesQuery[] = []
    await getJson(
      '/usage/timeseries?range=all&grain=hour&metric=cost',
      deps({
        timeseries: async (query) => {
          seen.push(query)
          return []
        },
      }),
    )
    expect(Date.parse(seen[0]!.toIso) - Date.parse(seen[0]!.fromIso)).toBe(30 * 86_400_000)
  })

  it('answers one `value` key per bucket without a grouping, empty buckets as 0', async () => {
    const { body } = await getJson<Series>(
      '/usage/timeseries?metric=cost',
      rowsOf([
        { bucket: '2026-01-09', groupKey: null, value: '1.5' },
        { bucket: '2026-01-10', groupKey: null, value: null },
      ]),
    )
    expect(body).toEqual({
      buckets: [
        { bucket: '2026-01-09', groups: { value: 1.5 } },
        { bucket: '2026-01-10', groups: { value: 0 } },
      ],
      groupKeys: ['value'],
    })
  })

  it('keeps null for a ratio or percentile with no data', async () => {
    const { body } = await getJson<Series>(
      '/usage/timeseries?metric=cache_ratio',
      rowsOf([{ bucket: '2026-01-10', groupKey: null, value: null }]),
    )
    expect(body.buckets[0]?.groups).toEqual({ value: null })
  })

  it('sorts the group keys by total, fills a missing cell and names a NULL key "(unset)"', async () => {
    const { body } = await getJson<Series>(
      '/usage/timeseries?metric=cost&groupBy=source',
      rowsOf([
        { bucket: '2026-01-09', groupKey: 'small', value: 1 },
        { bucket: '2026-01-09', groupKey: 'big', value: 5 },
        { bucket: '2026-01-10', groupKey: null, value: 2 },
        { bucket: '2026-01-11', groupKey: null, value: null },
      ]),
    )
    expect(body.groupKeys).toEqual(['big', '(unset)', 'small'])
    expect(body.buckets).toEqual([
      { bucket: '2026-01-09', groups: { big: 5, '(unset)': 0, small: 1 } },
      { bucket: '2026-01-10', groups: { big: 0, '(unset)': 2, small: 0 } },
      { bucket: '2026-01-11', groups: { big: 0, '(unset)': 0, small: 0 } },
    ])
  })

  it('folds the tail of an additive metric into "other" with ?top', async () => {
    const { body } = await getJson<Series>(
      '/usage/timeseries?metric=cost&groupBy=source&top=1',
      rowsOf([
        { bucket: '2026-01-09', groupKey: 'a', value: 5 },
        { bucket: '2026-01-09', groupKey: 'b', value: 2 },
        { bucket: '2026-01-09', groupKey: 'c', value: 1 },
      ]),
    )
    expect(body.groupKeys).toEqual(['a', 'other'])
    expect(body.buckets[0]?.groups).toEqual({ a: 5, other: 3 })
  })

  it('does not fold a ratio', async () => {
    const { body } = await getJson<Series>(
      '/usage/timeseries?metric=error_rate&groupBy=source&top=1',
      rowsOf([
        { bucket: '2026-01-09', groupKey: 'a', value: 0.5 },
        { bucket: '2026-01-09', groupKey: 'b', value: 0.25 },
      ]),
    )
    expect(body.groupKeys).toEqual(['a', 'b'])
  })

  it('rejects an unknown metric with 422 once the bearer is right', async () => {
    expect((await getJson('/usage/timeseries?metric=nope')).status).toBe(422)
  })
})
