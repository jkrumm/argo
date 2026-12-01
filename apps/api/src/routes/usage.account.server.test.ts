import { describe, it, expect, beforeAll, afterEach } from 'bun:test'
import { Elysia } from 'elysia'
import { usageRoutes } from './usage.js'
import { runMigrations } from '../db/index.js'
import {
  deleteUsageBySource,
  grandTotal,
  seedUsageRecords,
  seriesTotals,
  type SeedRecord,
  type TimeseriesBody,
} from '../test/usage-seed.js'

beforeAll(async () => {
  await runMigrations()
})

const app = new Elysia().use(usageRoutes)

// Everything this file writes carries this source and the two accounts below, so cleanup and
// assertions stay scoped to it.
const SOURCE = 'account-test'
const A = 'zz-test-a'
const B = 'zz-test-b'

function payload(sourceId: string, account: string | null, costUsd = 1): SeedRecord {
  return {
    source: SOURCE,
    source_id: sourceId,
    ts: new Date().toISOString(),
    machine: 'm1',
    billing: 'max',
    account,
    cost_usd: costUsd,
  }
}

const ingest = (records: SeedRecord[]) => seedUsageRecords(records)

async function getJson<T>(path: string): Promise<T> {
  const res = await app.handle(new Request(`http://localhost${path}`))
  expect(res.status).toBe(200)
  return (await res.json()) as T
}

describe('usage account attribution', () => {
  afterEach(async () => {
    await deleteUsageBySource(SOURCE)
  })

  it('a malformed account filter is rejected', async () => {
    const res = await app.handle(
      new Request('http://localhost/usage/timeseries?range=7d&metric=cost&account=IU!'),
    )
    expect(res.status).toBe(422)
  })

  it('groups and filters by account', async () => {
    await ingest([payload('b1', A, 3), payload('b2', B, 1), payload('b3', null, 2)])
    const scope = `sources=${SOURCE}`

    const grouped = await getJson<TimeseriesBody>(
      `/usage/timeseries?range=7d&metric=cost&groupBy=account&${scope}`,
    )
    expect(seriesTotals(grouped)).toEqual({ [A]: 3, [B]: 1, '(unset)': 2 })

    const filtered = await getJson<TimeseriesBody>(
      `/usage/timeseries?range=7d&metric=cost&${scope}&account=${B}`,
    )
    expect(grandTotal(filtered)).toBe(1)

    const both = await getJson<TimeseriesBody>(
      `/usage/timeseries?range=7d&metric=cost&${scope}&account=${B}&account=${A}`,
    )
    expect(grandTotal(both)).toBe(4)
  })

  it('timeseries filters and groups by account', async () => {
    await ingest([payload('t1', A, 3), payload('t2', B, 1)])
    const scope = `sources=${SOURCE}`

    const split = await getJson<{ groupKeys: string[] }>(
      `/usage/timeseries?range=7d&metric=cost&groupBy=account&${scope}`,
    )
    expect(split.groupKeys.toSorted()).toEqual([A, B])

    const filtered = await getJson<{ buckets: Array<{ groups: Record<string, number> }> }>(
      `/usage/timeseries?range=7d&metric=cost&${scope}&account=${A}`,
    )
    const sum = filtered.buckets.reduce((acc, b) => acc + (b.groups['value'] ?? 0), 0)
    expect(sum).toBe(3)
  })

  it('filters the 30 d total by account', async () => {
    await ingest([payload('h1', A, 3), payload('h2', B, 1)])
    const scope = `range=30d&metric=cost&sources=${SOURCE}`
    const a = await getJson<TimeseriesBody>(`/usage/timeseries?${scope}&account=${A}`)
    const both = await getJson<TimeseriesBody>(
      `/usage/timeseries?${scope}&account=${A}&account=${B}`,
    )
    expect(grandTotal(a)).toBe(3)
    expect(grandTotal(both)).toBe(4)
  })
})
