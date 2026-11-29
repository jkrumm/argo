import { describe, expect, it } from 'bun:test'
import type { DepotPlan, DepotTrade } from '../api/types'
import {
  barsAhead,
  changeWords,
  currentPlan,
  investedSplit,
  nextExecution,
  pausedMonths,
  planHeadline,
  planShort,
} from './depot-plan'

const plan = (over: Partial<DepotPlan> = {}): DepotPlan => ({
  id: 1,
  isin: 'AAA',
  name: null,
  amount_cents: 30_000,
  rhythm: 'monthly',
  day: 1,
  state: 'active',
  next_on: '2026-12-01',
  read_at: '2026-11-28T10:00:00Z',
  source: 'ing',
  changes: [],
  months: [],
  ...over,
})

describe('the current plan of an instrument', () => {
  it('prefers an active plan over a paused one and ignores an ended one', () => {
    const paused = plan({ id: 2, state: 'paused' })
    expect(currentPlan([paused, plan()])?.id).toBe(1)
    expect(currentPlan([plan({ state: 'ended' }), paused])?.id).toBe(2)
    expect(currentPlan([plan({ state: 'ended' })])).toBeNull()
  })
})

describe('the next execution', () => {
  it("is ING's next day while that is not past", () => {
    expect(nextExecution(plan(), '2026-11-29')).toBe('2026-12-01')
    expect(nextExecution(plan(), '2026-12-01')).toBe('2026-12-01')
  })

  it("steps on by the plan's rhythm once ING's day is past", () => {
    expect(nextExecution(plan(), '2026-12-02')).toBe('2027-01-01')
    expect(nextExecution(plan({ rhythm: 'quarterly' }), '2026-12-02')).toBe('2027-03-01')
  })

  it('cuts the plan day to a short month and returns to it after', () => {
    const late = plan({ day: 31, next_on: '2027-01-31' })
    expect(nextExecution(late, '2027-02-01')).toBe('2027-02-28')
    expect(nextExecution(late, '2027-03-01')).toBe('2027-03-31')
  })

  it('is none for a paused plan, or one with nothing to count from', () => {
    expect(nextExecution(plan({ state: 'paused' }), '2026-11-29')).toBeNull()
    expect(nextExecution(plan({ next_on: null }), '2026-11-29')).toBeNull()
    expect(nextExecution(plan({ day: null }), '2026-12-02')).toBeNull()
  })
})

describe('the words of a plan', () => {
  it('writes the card and the row', () => {
    expect(planHeadline(plan(), '2026-11-29')).toBe(
      'Sparplan 300 € monatlich · nächste Ausführung 01.12.',
    )
    expect(planShort(plan(), '2026-11-29')).toBe('300 € · 01.12.')
  })

  it('names no next execution for a paused plan', () => {
    const paused = plan({ state: 'paused', amount_cents: 1_250 })
    expect(planHeadline(paused, '2026-11-29')).toBe('Sparplan 12,50 € monatlich')
    expect(planShort(paused, '2026-11-29')).toBe('12,50 € · pausiert')
  })

  it('reads the comma separated change of the terms', () => {
    expect(changeWords('amount,paused')).toBe('Amount, Paused')
    expect(changeWords('created')).toBe('Set up')
  })
})

describe('the paused months', () => {
  const month = (due_on: string, status: 'paused' | 'executed') => ({
    month: due_on.slice(0, 7),
    due_on,
    status,
    expected_cents: 0,
    executed_cents: 0,
    trade_ids: [],
  })

  it('are the paused ones whose day is not ahead, over every plan life', () => {
    const plans = [
      plan({ months: [month('2026-09-01', 'paused'), month('2026-10-01', 'executed')] }),
      plan({ id: 2, months: [month('2026-11-01', 'paused'), month('2026-12-15', 'paused')] }),
    ]
    expect(pausedMonths(plans, '2026-11-29').map((m) => m.due_on)).toEqual([
      '2026-11-01',
      '2026-09-01',
    ])
  })
})

describe('invested by plan and by single orders', () => {
  const buy = (amount_cents: number, planned: boolean, side: 'buy' | 'sell' = 'buy') =>
    ({ side, amount_cents, plan: planned }) as DepotTrade

  it('sums the buys of each and leaves the sales out', () => {
    expect(
      investedSplit([
        buy(30_000, true),
        buy(30_000, true),
        buy(5_000, false),
        buy(9_000, false, 'sell'),
      ]),
    ).toEqual({ plan: { cents: 60_000, count: 2 }, single: { cents: 5_000, count: 1 } })
  })
})

describe('bar slots to the next execution', () => {
  const at = (day: string): number => Date.parse(`${day}T00:00:00Z`) / 1000

  it('counts weekdays on a day chart', () => {
    // Friday 2026-11-27 to Tuesday 2026-12-01: Monday and Tuesday.
    expect(barsAhead(at('2026-11-27'), '2026-12-01', '1d')).toBe(2)
    // A target on a Saturday still takes a slot of its own.
    expect(barsAhead(at('2026-11-27'), '2026-11-28', '1d')).toBe(1)
  })

  it('counts weeks and months on the longer intervals', () => {
    expect(barsAhead(at('2026-11-23'), '2026-12-01', '1w')).toBe(1)
    expect(barsAhead(at('2026-11-01'), '2026-12-01', '1mo')).toBe(1)
  })

  it('is zero for a day not past the newest bar', () => {
    expect(barsAhead(at('2026-12-01'), '2026-12-01', '1d')).toBe(0)
  })
})
