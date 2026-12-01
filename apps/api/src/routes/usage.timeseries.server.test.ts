import { describe, it, expect, beforeAll, afterEach } from 'bun:test'
import { Elysia } from 'elysia'
import { usageRoutes } from './usage.js'
import { runMigrations } from '../db/index.js'
import { deleteAllUsageRecords, seedUsageRecords } from '../test/usage-seed.js'

beforeAll(async () => {
  await runMigrations()
})

describe('GET /usage/timeseries', () => {
  afterEach(async () => {
    await deleteAllUsageRecords()
  })

  it('returns zero-filled buckets for empty window metric=cost groupBy=none', async () => {
    const app = new Elysia().use(usageRoutes)
    const res = await app.handle(
      new Request('http://localhost/usage/timeseries?range=7d&grain=day&metric=cost&groupBy=none'),
    )
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      buckets: Array<{ bucket: string; groups: Record<string, number | null> }>
      groupKeys: string[]
    }
    expect(body.groupKeys).toEqual(['value'])
    expect(body.buckets.length).toBeGreaterThanOrEqual(7)
    expect(body.buckets[0]?.groups['value']).toBe(0)
  })

  it('aggregates cost per day across 3 rows on 2 days', async () => {
    const t1 = new Date().toISOString()
    const t2 = new Date(Date.now() - 86_400_000).toISOString()
    await seedUsageRecords({
      source: 'test',
      source_id: 'id-1',
      grain: 'event',
      ts: t1,
      billing: 'max',
      cost_usd: 1,
      ingested_at: t1,
    })
    await seedUsageRecords({
      source: 'test',
      source_id: 'id-2',
      grain: 'event',
      ts: t1,
      billing: 'max',
      cost_usd: 2,
      ingested_at: t1,
    })
    await seedUsageRecords({
      source: 'test',
      source_id: 'id-3',
      grain: 'event',
      ts: t2,
      billing: 'max',
      cost_usd: 3,
      ingested_at: t2,
    })

    const app = new Elysia().use(usageRoutes)
    const res = await app.handle(
      new Request('http://localhost/usage/timeseries?range=7d&grain=day&metric=cost&groupBy=none'),
    )
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      buckets: Array<{ bucket: string; groups: Record<string, number | null> }>
    }
    const todayBucket = new Date().toISOString().slice(0, 10)
    const yesterdayBucket = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)
    const today = body.buckets.find((b) => b.bucket === todayBucket)
    const yesterday = body.buckets.find((b) => b.bucket === yesterdayBucket)
    expect(today?.groups['value']).toBe(3)
    expect(yesterday?.groups['value']).toBe(3)
  })

  it('groupBy=source returns both sources sorted by descending total', async () => {
    const ts = new Date().toISOString()
    await seedUsageRecords({
      source: 'alpha',
      source_id: 'id-1',
      grain: 'event',
      ts,
      billing: 'max',
      cost_usd: 5,
      ingested_at: ts,
    })
    await seedUsageRecords({
      source: 'beta',
      source_id: 'id-2',
      grain: 'event',
      ts,
      billing: 'max',
      cost_usd: 1,
      ingested_at: ts,
    })

    const app = new Elysia().use(usageRoutes)
    const res = await app.handle(
      new Request(
        'http://localhost/usage/timeseries?range=7d&grain=day&metric=cost&groupBy=source',
      ),
    )
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      buckets: Array<{ bucket: string; groups: Record<string, number | null> }>
      groupKeys: string[]
    }
    expect(body.groupKeys).toEqual(['alpha', 'beta'])
  })

  it('filters by sources array', async () => {
    const ts = new Date().toISOString()
    await seedUsageRecords({
      source: 'foo',
      source_id: 'id-1',
      grain: 'event',
      ts,
      billing: 'max',
      cost_usd: 1,
      ingested_at: ts,
    })
    await seedUsageRecords({
      source: 'bar',
      source_id: 'id-2',
      grain: 'event',
      ts,
      billing: 'max',
      cost_usd: 2,
      ingested_at: ts,
    })

    const app = new Elysia().use(usageRoutes)
    const res = await app.handle(
      new Request(
        'http://localhost/usage/timeseries?range=7d&grain=day&metric=cost&groupBy=source&sources=foo',
      ),
    )
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      buckets: Array<{ bucket: string; groups: Record<string, number | null> }>
      groupKeys: string[]
    }
    expect(body.groupKeys).toEqual(['foo'])
  })

  it('metric=tokens sums the counted token columns, excluding cache_read', async () => {
    const ts = new Date().toISOString()
    await seedUsageRecords({
      source: 'test',
      source_id: 'id-1',
      grain: 'event',
      ts,
      billing: 'max',
      input_tokens: 1,
      output_tokens: 2,
      cache_read_tokens: 3,
      cache_write_tokens: 4,
      reasoning_tokens: 5,
      ingested_at: ts,
    })

    const app = new Elysia().use(usageRoutes)
    const res = await app.handle(
      new Request(
        'http://localhost/usage/timeseries?range=7d&grain=day&metric=tokens&groupBy=none',
      ),
    )
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      buckets: Array<{ bucket: string; groups: Record<string, number | null> }>
    }
    // input(1) + output(2) + cache_write(4) + reasoning(5) = 12; cache_read(3) is
    // excluded (Anthropic reports it as an accumulated total, so summing re-counts it).
    const today = body.buckets.find((b) => b.groups['value'] === 12)
    expect(today).toBeDefined()
  })

  it('metric=cache_ratio returns weighted ratio per bucket', async () => {
    const ts = new Date().toISOString()
    await seedUsageRecords({
      source: 'test',
      source_id: 'id-1',
      grain: 'event',
      ts,
      billing: 'max',
      cache_read_tokens: 400,
      input_tokens: 600,
      ingested_at: ts,
    })

    const app = new Elysia().use(usageRoutes)
    const res = await app.handle(
      new Request(
        'http://localhost/usage/timeseries?range=7d&grain=day&metric=cache_ratio&groupBy=none',
      ),
    )
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      buckets: Array<{ bucket: string; groups: Record<string, number | null> }>
    }
    const today = body.buckets.find((b) => {
      const v = b.groups['value']
      return v !== null && v !== undefined && Math.abs(v - 0.4) < 0.001
    })
    expect(today).toBeDefined()
  })

  it('reports error_rate as errors over calls per day, null on a day with no calls', async () => {
    const ts = new Date().toISOString()
    await seedUsageRecords([
      { source: 'test', source_id: 'ok-1', grain: 'event', ts, billing: 'max', ingested_at: ts },
      { source: 'test', source_id: 'ok-2', grain: 'event', ts, billing: 'max', ingested_at: ts },
      { source: 'test', source_id: 'ok-3', grain: 'event', ts, billing: 'max', ingested_at: ts },
      {
        source: 'test',
        source_id: 'err-1',
        grain: 'event',
        ts,
        billing: 'max',
        outcome: 'error',
        ingested_at: ts,
      },
    ])

    const app = new Elysia().use(usageRoutes)
    const res = await app.handle(
      new Request(
        'http://localhost/usage/timeseries?range=7d&grain=day&metric=error_rate&groupBy=none',
      ),
    )
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      buckets: Array<{ bucket: string; groups: Record<string, number | null> }>
    }
    const values = body.buckets.map((b) => b.groups['value'])
    expect(values.at(-1)).toBeCloseTo(0.25, 5)
    expect(values.at(0)).toBeNull()
  })
  it('buckets NULL project as (unset)', async () => {
    const ts = new Date().toISOString()
    await seedUsageRecords({
      source: 'test',
      source_id: 'id-1',
      grain: 'event',
      ts,
      billing: 'max',
      project: null,
      cost_usd: 1,
      ingested_at: ts,
    })

    const app = new Elysia().use(usageRoutes)
    const res = await app.handle(
      new Request('http://localhost/usage/timeseries?range=7d&metric=cost&groupBy=project'),
    )
    expect(res.status).toBe(200)
    const body = (await res.json()) as { groupKeys: string[] }
    expect(body.groupKeys).toEqual(['(unset)'])
  })

  it('metric=errors counts only error rows', async () => {
    const ts = new Date().toISOString()
    await seedUsageRecords([
      {
        source: 'test',
        source_id: 'id-1',
        grain: 'event',
        ts,
        billing: 'max',
        outcome: 'ok',
        cost_usd: 1,
        ingested_at: ts,
      },
      {
        source: 'test',
        source_id: 'id-2',
        grain: 'event',
        ts,
        billing: 'max',
        outcome: 'error',
        cost_usd: 1,
        ingested_at: ts,
      },
      {
        source: 'test',
        source_id: 'id-3',
        grain: 'event',
        ts,
        billing: 'max',
        outcome: 'error',
        cost_usd: 1,
        ingested_at: ts,
      },
    ])

    const app = new Elysia().use(usageRoutes)
    const res = await app.handle(
      new Request(
        'http://localhost/usage/timeseries?range=7d&grain=day&metric=errors&groupBy=none',
      ),
    )
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      buckets: Array<{ groups: Record<string, number | null> }>
    }
    expect(body.buckets.reduce((sum, b) => sum + (b.groups['value'] ?? 0), 0)).toBe(2)
  })
})
