import { describe, expect, it } from 'bun:test'
import { fakeUsageSource } from '../ports/fakes.js'
import { getJson } from '../test/handle.js'
import type { UsageSource } from '../ports/usage.js'

// The quota and picker routes on a fake source (no database): what a request parses into, what the use case
// asks the port for, and how the rows come back. The SQL itself is pinned in usage.quota.server.test.ts.

const NOW = new Date('2026-01-10T12:00:00.000Z')
const clock = () => NOW
const usageDeps = (usage: Partial<UsageSource>) => ({ usage: fakeUsageSource(usage), clock })
const epoch = (iso: string) => Date.parse(iso) / 1000

describe('GET /usage/quota', () => {
  it('asks for the window ending now, with the bucket width of its length and the accounts as a list', async () => {
    const seen: unknown[] = []
    const { body } = await getJson<{ bucketMinutes: number }>(
      '/usage/quota?hours=100&account=me',
      usageDeps({
        quotaSeries: async (query) => {
          seen.push(query)
          return { points: [], resets: [] }
        },
      }),
    )
    expect(body.bucketMinutes).toBe(60)
    expect(seen).toEqual([
      {
        fromIso: new Date(NOW.getTime() - 100 * 3_600_000).toISOString(),
        accounts: ['me'],
        bucketMinutes: 60,
      },
    ])
  })

  it('groups the points per account in the order the source gave them, with null readings kept null', async () => {
    const { status, body } = await getJson<{
      series: Array<{ account: string; points: unknown[] }>
      resets: unknown[]
    }>(
      '/usage/quota',
      usageDeps({
        quotaSeries: async () => ({
          points: [
            {
              account: 'me',
              epoch: epoch('2026-01-10T10:00:00Z'),
              fiveHourPct: 10,
              sevenDayPct: null,
            },
            {
              account: 'me',
              epoch: epoch('2026-01-10T10:15:00Z'),
              fiveHourPct: null,
              sevenDayPct: 21,
            },
            {
              account: 'me2',
              epoch: epoch('2026-01-10T10:00:00Z'),
              fiveHourPct: 5,
              sevenDayPct: 6,
            },
          ],
          resets: [{ account: 'me', window: 'five_hour', epoch: epoch('2026-01-10T11:00:00Z') }],
        }),
      }),
    )
    expect(status).toBe(200)
    expect(body.series).toEqual([
      {
        account: 'me',
        points: [
          { at: '2026-01-10T10:00:00.000Z', fiveHourPct: 10, sevenDayPct: null },
          { at: '2026-01-10T10:15:00.000Z', fiveHourPct: null, sevenDayPct: 21 },
        ],
      },
      {
        account: 'me2',
        points: [{ at: '2026-01-10T10:00:00.000Z', fiveHourPct: 5, sevenDayPct: 6 }],
      },
    ])
    expect(body.resets).toEqual([
      { account: 'me', window: 'five_hour', at: '2026-01-10T11:00:00.000Z' },
    ])
  })

  it('rejects an hours value outside 1..8760 and a malformed account', async () => {
    expect((await getJson('/usage/quota?hours=0')).status).toBe(422)
    expect((await getJson('/usage/quota?hours=8761')).status).toBe(422)
    expect((await getJson('/usage/quota?account=NOT%20VALID')).status).toBe(422)
  })

  it('widens the bucket with the window', async () => {
    const widths = await Promise.all(
      [72, 73, 720, 721].map(
        async (hours) =>
          (await getJson<{ bucketMinutes: number }>(`/usage/quota?hours=${hours}`, usageDeps({})))
            .body.bucketMinutes,
      ),
    )
    expect(widths).toEqual([15, 60, 60, 1440])
  })
})

describe('GET /usage/quota-latest', () => {
  it('returns the instants as ISO, the percents as numbers and a missing auth flag as false', async () => {
    const { body } = await getJson<{ accounts: unknown[] }>(
      '/usage/quota-latest',
      usageDeps({
        latestQuota: async () => [
          {
            account: 'me',
            sampledAt: '2026-01-10 11:55:00+00',
            fiveHourPct: 12,
            sevenDayPct: null,
            sevenDayResetsAt: '2026-01-14 08:00:00+00',
            authOk: null,
          },
        ],
      }),
    )
    expect(body.accounts).toEqual([
      {
        account: 'me',
        sampledAt: '2026-01-10T11:55:00.000Z',
        fiveHourPct: 12,
        sevenDayPct: null,
        sevenDayResetsAt: '2026-01-14T08:00:00.000Z',
        authOk: false,
      },
    ])
  })

  it('is an empty list without samples', async () => {
    expect((await getJson('/usage/quota-latest', usageDeps({}))).body).toEqual({ accounts: [] })
  })
})

describe('GET /usage/account-picks/summary', () => {
  const counts = [
    { lane: 'lead', picked: 'me', reason: 'home', count: 8, staleCount: 1 },
    { lane: 'lead', picked: 'spill', reason: 'spill', count: 2, staleCount: 0 },
  ]

  it('is hourly up to 72 h and daily beyond, and passes groupBy on', async () => {
    const seen: Array<{ bucketHours: number; groupBy: string }> = []
    const source = usageDeps({
      pickSummary: async ({ bucketHours, groupBy }) => {
        seen.push({ bucketHours, groupBy })
        return { counts: [], series: [] }
      },
    })
    await getJson('/usage/account-picks/summary?hours=72', source)
    await getJson('/usage/account-picks/summary?hours=73&groupBy=reason', source)
    expect(seen).toEqual([
      { bucketHours: 1, groupBy: 'picked' },
      { bucketHours: 24, groupBy: 'reason' },
    ])
  })

  it('totals the counts, rates the spills per lane and sorts the keys', async () => {
    const { body } = await getJson<{
      total: number
      lanes: unknown[]
      pickedKeys: string[]
      series: unknown[]
    }>(
      '/usage/account-picks/summary',
      usageDeps({
        pickSummary: async () => ({
          counts,
          series: [
            { epoch: epoch('2026-01-10T10:00:00Z'), key: 'spill', count: 2 },
            { epoch: epoch('2026-01-10T10:00:00Z'), key: 'me', count: 3 },
            { epoch: epoch('2026-01-10T11:00:00Z'), key: 'me', count: 5 },
          ],
        }),
      }),
    )
    expect(body.total).toBe(10)
    expect(body.lanes).toEqual([{ lane: 'lead', total: 10, spills: 2, spillRate: 0.2 }])
    expect(body.pickedKeys).toEqual(['me', 'spill'])
    expect(body.series).toEqual([
      { at: '2026-01-10T10:00:00.000Z', picks: { spill: 2, me: 3 } },
      { at: '2026-01-10T11:00:00.000Z', picks: { me: 5 } },
    ])
  })
})

describe('GET /usage/account-picks', () => {
  it('reads the last hours before now and reads malformed snapshot entries as unknown', async () => {
    const seen: string[] = []
    const { body } = await getJson<{ picks: unknown[] }>(
      '/usage/account-picks?hours=2',
      usageDeps({
        picks: async (fromIso) => {
          seen.push(fromIso)
          return [
            {
              ts: new Date('2026-01-10T11:00:00Z'),
              lane: 'lead',
              picked: 'me',
              reason: 'home',
              stale: false,
              snapshot: { me: { s: 10, w: 20 }, me2: { s: null, w: 5 }, bad: 'x' },
            },
          ]
        },
      }),
    )
    expect(seen).toEqual(['2026-01-10T10:00:00.000Z'])
    expect(body.picks).toEqual([
      {
        ts: '2026-01-10T11:00:00.000Z',
        lane: 'lead',
        picked: 'me',
        reason: 'home',
        stale: false,
        snapshot: { me: { s: 10, w: 20 }, me2: { s: null, w: 5 }, bad: { s: null, w: null } },
      },
    ])
  })

  it('caps hours at 504', async () => {
    expect((await getJson('/usage/account-picks?hours=505')).status).toBe(422)
  })
})

describe('GET /usage/routing/windows', () => {
  it('derives the unused capacity and the wait to the first pick, and summarises per account', async () => {
    const { body } = await getJson<{
      windows: Array<Record<string, unknown>>
      summary: Array<Record<string, unknown>>
    }>(
      '/usage/routing/windows',
      usageDeps({
        quotaWindows: async () => [
          {
            account: 'me',
            window: 'five_hour',
            resetAt: '2026-01-09T10:00:00.000Z',
            pct: 70,
            lastSample: '2026-01-09T09:58:00.000Z',
            firstPick: '2026-01-09T10:30:00.000Z',
          },
          {
            account: 'me',
            window: 'five_hour',
            resetAt: '2026-01-09T15:00:00.000Z',
            pct: null,
            lastSample: null,
            firstPick: null,
          },
        ],
      }),
    )
    expect(body.windows[0]).toMatchObject({
      pctAtReset: 70,
      unusedPct: 30,
      minutesToFirstPick: 30,
      firstPickAt: '2026-01-09T10:30:00.000Z',
    })
    expect(body.windows[1]).toMatchObject({
      pctAtReset: null,
      unusedPct: null,
      minutesToFirstPick: null,
    })
    expect(body.summary).toHaveLength(1)
    expect(body.summary[0]).toMatchObject({
      account: 'me',
      window: 'five_hour',
      resets: 2,
      neverPickedAfter: 1,
    })
  })
})
