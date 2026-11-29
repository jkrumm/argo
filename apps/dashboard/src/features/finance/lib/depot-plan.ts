/**
 * The savings plan as the depot page reads it (docs/design/depot-page.md §The core and its savings plan). ING's plan is the
 * record; nothing here changes it, and the next execution is the only day ahead this ever names.
 */
import type {
  DepotPlan,
  DepotPlanChange,
  DepotPlanMonth,
  DepotPlanRhythm,
  DepotPlanState,
  DepotTrade,
} from '../api/types'
import { eurDe } from './depot-number'

const MONTHS_PER_RHYTHM: Record<DepotPlanRhythm, number> = {
  monthly: 1,
  bimonthly: 2,
  quarterly: 3,
  semiannual: 6,
  yearly: 12,
}

const RHYTHM_WORD: Record<DepotPlanRhythm, string> = {
  monthly: 'monatlich',
  bimonthly: 'alle 2 Monate',
  quarterly: 'vierteljährlich',
  semiannual: 'halbjährlich',
  yearly: 'jährlich',
}

const STATE_WORD: Record<DepotPlanState, string> = {
  active: 'aktiv',
  paused: 'pausiert',
  ended: 'beendet',
}

export const rhythmWord = (rhythm: DepotPlanRhythm): string => RHYTHM_WORD[rhythm]
export const stateWord = (state: DepotPlanState): string => STATE_WORD[state]

/** A plan amount: `300 €`, with cents only where there are some (`12,50 €`). */
export const planAmount = (cents: number): string => eurDe(cents, cents % 100 !== 0)

/** `01.12.` of a `YYYY-MM-DD` day. */
export const shortDay = (day: string): string => `${day.slice(8, 10)}.${day.slice(5, 7)}.`

/** The plans of the instruments a row stands for, ended ones included. */
export const plansOf = (plans: readonly DepotPlan[], instruments: readonly string[]): DepotPlan[] =>
  plans.filter((plan) => instruments.includes(plan.isin))

/** The plan that makes a row the core: an active one, else a paused one. An ended plan does not count. */
export function currentPlan(plans: readonly DepotPlan[]): DepotPlan | null {
  return (
    plans.find((plan) => plan.state === 'active') ??
    plans.find((plan) => plan.state === 'paused') ??
    null
  )
}

/** The day `day` of the month `months` after `from`'s, cut to the length of that month. */
function dueAfter(from: string, months: number, day: number): string {
  const total = Number(from.slice(0, 4)) * 12 + Number(from.slice(5, 7)) - 1 + months
  const year = Math.floor(total / 12)
  const month = (total % 12) + 1
  const length = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${year}-${pad(month)}-${pad(Math.min(day, length))}`
}

/**
 * The next execution of an active plan: ING's `next_on`. Once that day is past and ING has not been read since, it steps
 * on by the plan's own rhythm and day to the first date not before `today`. Null for a plan that is not active, and for
 * one ING gave neither a next day nor a day to count from.
 */
export function nextExecution(plan: DepotPlan, today: string): string | null {
  if (plan.state !== 'active' || plan.next_on === null) return null
  if (plan.next_on >= today) return plan.next_on
  if (plan.day === null) return null
  const step = MONTHS_PER_RHYTHM[plan.rhythm]
  for (let months = step; ; months += step) {
    const due = dueAfter(plan.next_on, months, plan.day)
    if (due >= today) return due
  }
}

/** The plan card's words: `Sparplan 300 € monatlich · nächste Ausführung 01.12.`; the state stands beside it. */
export function planHeadline(plan: DepotPlan, today: string): string {
  const next = nextExecution(plan, today)
  const terms = `Sparplan ${planAmount(plan.amount_cents)} ${rhythmWord(plan.rhythm)}`
  return next === null ? terms : `${terms} · nächste Ausführung ${shortDay(next)}`
}

/** The short form of a row of the sidebar and the Board: `300 € · 01.12.`, or `300 € · pausiert`. */
export function planShort(plan: DepotPlan, today: string): string {
  const next = nextExecution(plan, today)
  const amount = planAmount(plan.amount_cents)
  if (next !== null) return `${amount} · ${shortDay(next)}`
  return plan.state === 'active' ? amount : `${amount} · ${stateWord(plan.state)}`
}

/** The terms of every plan life of an instrument, newest first. */
export const planChanges = (plans: readonly DepotPlan[]): DepotPlanChange[] =>
  plans
    .flatMap((plan) => plan.changes)
    .toSorted((a, b) => b.valid_from.localeCompare(a.valid_from) || b.id - a.id)

export type PlanMonthRow = DepotPlanMonth & { plan_id: number }

/** The expected months of every plan life, newest first. */
export const planMonths = (plans: readonly DepotPlan[]): PlanMonthRow[] =>
  plans
    .flatMap((plan) => plan.months.map((month) => ({ ...month, plan_id: plan.id })))
    .toSorted((a, b) => b.due_on.localeCompare(a.due_on) || b.plan_id - a.plan_id)

/** The months a plan was paused whose day is not ahead: the gaps the chart marks. */
export const pausedMonths = (plans: readonly DepotPlan[], today: string): PlanMonthRow[] =>
  planMonths(plans).filter((month) => month.status === 'paused' && month.due_on <= today)

const CHANGE_WORD: Record<string, string> = {
  created: 'Set up',
  amount: 'Amount',
  rhythm: 'Rhythm',
  day: 'Day',
  paused: 'Paused',
  resumed: 'Resumed',
  ended: 'Ended',
}

/** What a change of the terms was: `created` or the comma separated list of what differs. */
export const changeWords = (change: string): string =>
  change
    .split(',')
    .map((part) => CHANGE_WORD[part.trim()] ?? part.trim())
    .join(', ')

export type Bought = { cents: number; count: number }

/** What was bought by the plan and what by single orders: the settlement cash of the buys. */
export function investedSplit(trades: readonly DepotTrade[]): { plan: Bought; single: Bought } {
  const split = { plan: { cents: 0, count: 0 }, single: { cents: 0, count: 0 } }
  for (const trade of trades) {
    if (trade.side !== 'buy') continue
    const side = trade.plan ? split.plan : split.single
    side.cents += trade.amount_cents
    side.count += 1
  }
  return split
}

const DAY_MS = 86_400_000

/**
 * How many bar slots lie between the newest bar and the day `next`, for a line drawn past the last bar without inventing
 * bars: weekdays on a day chart (holidays are not known ahead), weeks on a week chart, months on a month chart. 0 when
 * `next` is not past the newest bar.
 */
export function barsAhead(lastTime: number, next: string, interval: '1d' | '1w' | '1mo'): number {
  const from = lastTime * 1000
  const to = Date.parse(`${next}T00:00:00Z`)
  if (to <= from) return 0
  const last = new Date(from)
  const target = new Date(to)
  if (interval === '1mo') {
    return (
      (target.getUTCFullYear() - last.getUTCFullYear()) * 12 +
      target.getUTCMonth() -
      last.getUTCMonth()
    )
  }
  if (interval === '1w') {
    const monday = (ms: number): number => ms - ((new Date(ms).getUTCDay() + 6) % 7) * DAY_MS
    return Math.round((monday(to) - monday(from)) / (7 * DAY_MS))
  }
  let count = 0
  for (let ms = from + DAY_MS; ms <= to; ms += DAY_MS) {
    const weekday = new Date(ms).getUTCDay()
    // A target on a weekend runs on the Monday after: it still counts as one slot.
    if ((weekday !== 0 && weekday !== 6) || ms === to) count += 1
  }
  return count
}
