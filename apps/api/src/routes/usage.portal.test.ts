import { describe, expect, it } from 'bun:test'
import { fakeUsageSource } from '../ports/fakes.js'
import { getJson } from '../test/handle.js'
import type { UsageSource } from '../ports/usage.js'

// The IU portal routes on a fake source. The SQL is pinned in usage.portal.server.test.ts.

const NOW = new Date('2026-01-10T12:00:00.000Z')
const deps = (usage: Partial<UsageSource>) => ({ usage: fakeUsageSource(usage), clock: () => NOW })

describe('GET /usage/iu-budget', () => {
  it('is the empty budget of the personal key as of the clock while no portal day exists', async () => {
    const { status, body } = await getJson<Record<string, unknown>>('/usage/iu-budget', deps({}))
    expect(status).toBe(200)
    expect(body).toMatchObject({
      iuKey: 'personal',
      limitUsd: 500,
      fetchedAt: null,
      windowTo: '2026-01-10',
      rolling30Usd: 0,
      underCapOn: null,
    })
  })

  it('sums the window of the newest portal day and asks the source for the requested key', async () => {
    const asked: Array<[string, string]> = []
    const { body } = await getJson<Record<string, unknown>>(
      '/usage/iu-budget?iuKey=athena-team',
      deps({
        latestPortalDay: async (key) => {
          asked.push(['latest', key])
          return { day: '2026-01-09', fetchedAt: '2026-01-09 23:30:00+00' }
        },
        portalCells: async (key, afterDay) => {
          asked.push([key, afterDay])
          return [
            { day: '2026-01-08', label: 'opus', usd: 40 },
            { day: '2026-01-09', label: 'opus', usd: 10 },
          ]
        },
      }),
    )
    expect(asked).toEqual([
      ['latest', 'athena-team'],
      ['athena-team', '2025-11-10'],
    ])
    expect(body).toMatchObject({
      iuKey: 'athena-team',
      limitUsd: 500,
      windowTo: '2026-01-09',
      rolling30Usd: 50,
      fetchedAt: '2026-01-09T23:30:00.000Z',
    })
  })

  it('rejects an unknown key', async () => {
    expect((await getJson('/usage/iu-budget?iuKey=all')).status).toBe(422)
  })
})

describe('GET /usage/iu-reconcile', () => {
  it('has no days without portal data', async () => {
    const { status, body } = await getJson<{ days: unknown[]; unpricedRows: number }>(
      '/usage/iu-reconcile',
      deps({
        portalReconcile: async () => ({
          portalDays: [],
          portalModels: [],
          trackedDays: [],
          trackedModels: [],
          unpricedRows: 3,
        }),
      }),
    )
    expect(status).toBe(200)
    expect(body.days).toEqual([])
    expect(body.unpricedRows).toBe(3)
  })

  it('compares portal and tracked per day, never reaching before the first portal day', async () => {
    const asked: unknown[] = []
    const { body } = await getJson<{
      iuKey: string
      days: Array<{ day: string; portalUsd: number; trackedUsd: number; deltaUsd: number }>
      windowTotals: { portalUsd: number; trackedUsd: number }
      models: Array<{ label: string; portalUsd: number; trackedUsd: number }>
    }>(
      '/usage/iu-reconcile?days=30',
      deps({
        latestPortalDay: async () => ({ day: '2026-01-09', fetchedAt: '2026-01-09 23:30:00+00' }),
        earliestPortalDay: async () => '2026-01-08',
        portalReconcile: async (query) => {
          asked.push(query)
          return {
            portalDays: [
              { key: '2026-01-08', usd: 10 },
              { key: '2026-01-09', usd: 20 },
            ],
            portalModels: [{ key: 'opus', usd: 30 }],
            trackedDays: [
              { key: '2026-01-08', usd: 9 },
              { key: '2026-01-09', usd: 25 },
            ],
            trackedModels: [{ key: 'opus', usd: 34 }],
            unpricedRows: 0,
          }
        },
      }),
    )
    expect(asked).toEqual([{ iuKey: 'personal', from: '2026-01-08', today: '2026-01-09' }])
    expect(body.iuKey).toBe('personal')
    expect(body.days.map((d) => [d.day, d.portalUsd, d.trackedUsd, d.deltaUsd])).toEqual([
      ['2026-01-08', 10, 9, -1],
      ['2026-01-09', 20, 25, 5],
    ])
    expect(body.windowTotals).toEqual({ portalUsd: 30, trackedUsd: 34 })
    expect(body.models).toEqual([{ label: 'opus', portalUsd: 30, trackedUsd: 34 }])
  })

  it('caps days at 90', async () => {
    expect((await getJson('/usage/iu-reconcile?days=91')).status).toBe(422)
  })
})
