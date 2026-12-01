import { describe, expect, it } from 'bun:test'
import { fakeUsageSource } from '../ports/fakes.js'
import { getJson } from '../test/handle.js'
import type { FlowRow, UsageFilters } from '../ports/usage.js'

// GET /usage/flow on a fake source (no database): the window and filters the port gets, the lens ranking and the
// fold past ?top, and the parameter validation. The SQL is pinned in usage.flow.server.test.ts.

const NOW = new Date('2026-09-01T12:00:00.000Z')
const DAY = 86_400_000

const flow = (over: Partial<FlowRow> & Pick<FlowRow, 'model'>): FlowRow => ({
  source: 'gateway',
  subTool: 'lead',
  cost: 0,
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  reasoning: 0,
  calls: 0,
  ...over,
})

const deps = (usage: Parameters<typeof fakeUsageSource>[0]) => ({
  usage: fakeUsageSource(usage),
  clock: () => NOW,
})

describe('GET /usage/flow', () => {
  it('asks the port for the window ending at the clock with the filter lists', async () => {
    const seen: Array<{ fromIso: string; toIso: string; filters: UsageFilters }> = []
    const { status } = await getJson(
      '/usage/flow?range=7d&sources=gateway&billing=max&account=me',
      deps({
        flowRows: async (query) => {
          seen.push(query)
          return []
        },
      }),
    )
    expect(status).toBe(200)
    expect(seen).toEqual([
      {
        fromIso: new Date(NOW.getTime() - 7 * DAY).toISOString(),
        toIso: NOW.toISOString(),
        filters: { sources: ['gateway'], billing: ['max'], account: ['me'] },
      },
    ])
  })

  it('ranks by cost, folds the tail past ?top into one other row, and keeps the total', async () => {
    const { body } = await getJson<{
      total: number
      rows: Array<{ source: string; model: string; cost: number; calls: number }>
    }>(
      '/usage/flow?range=7d&lens=cost&top=2',
      deps({
        flowRows: async () => [
          flow({ model: 'x', cost: 5, calls: 1 }),
          flow({ model: 'y', cost: 9, calls: 2 }),
          flow({ model: 'z', cost: 1, calls: 3 }),
          flow({ model: 'w', cost: 3, calls: 4 }),
        ],
      }),
    )
    expect(body.total).toBe(18)
    expect(body.rows.map((r) => r.model)).toEqual(['y', 'other'])
    expect(body.rows[1]).toMatchObject({ source: 'other', cost: 9, calls: 8 })
  })

  it('ranks by the token classes under lens=tokens, whatever the cost says', async () => {
    const { body } = await getJson<{
      total: number
      rows: Array<{ model: string; input: number; cost: number }>
    }>(
      '/usage/flow?range=7d&lens=tokens&top=2',
      deps({
        flowRows: async () => [
          flow({ model: 'p', cost: 100, input: 1 }),
          flow({ model: 'q', cost: 1, input: 50 }),
          flow({ model: 'r', cost: 2, input: 10 }),
        ],
      }),
    )
    expect(body.total).toBe(61)
    expect(body.rows.map((r) => r.model)).toEqual(['q', 'other'])
    expect(body.rows[1]).toMatchObject({ input: 11, cost: 102 })
  })

  it('answers 422 for a top outside 2..200 or an unknown lens', async () => {
    expect((await getJson('/usage/flow?top=1')).status).toBe(422)
    expect((await getJson('/usage/flow?top=201')).status).toBe(422)
    expect((await getJson('/usage/flow?lens=bytes')).status).toBe(422)
  })
})
