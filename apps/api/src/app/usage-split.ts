import { resolveRange, USAGE_DATA_FLOOR_ISO, type UsageRange } from '../lib/usage-query.js'
import { foldSplit } from '../lib/usage-split.js'
import type { Clock } from '../ports/deps.js'
import type { RhythmMetric, SplitBy, UsageFilters, UsageSource } from '../ports/usage.js'

// The usage page's wallet aggregates: `split` (a dimension's keys, each split by payer, with the equally long
// window before) and `rhythm` (weekday × hour of day in the reader's time zone). The SQL is in
// adapters/usage-source.ts; the folds and the window arithmetic are here.

type Ports = { source: UsageSource; clock: Clock }

const DAY_MS = 86_400_000
const RANGE_DAYS = { '7d': 7, '30d': 30, '90d': 90, all: null } as const

/** A time zone Postgres and the runtime both know; anything else reads as UTC. */
export function safeTimeZone(tz: string): string {
  try {
    Intl.DateTimeFormat('en', { timeZone: tz })
    return tz
  } catch {
    return 'UTC'
  }
}

/** `/usage/split`: each key's cost or fresh tokens by payer, and the prior window of the same length. */
export async function loadSplit(
  { source, clock }: Ports,
  query: {
    range: UsageRange
    by: SplitBy
    lens: 'cost' | 'tokens'
    top: number
    filters: UsageFilters
  },
) {
  const current = resolveRange(query.range, clock())
  const days = RANGE_DAYS[query.range]
  const priorFrom =
    days === null ? null : new Date(Date.parse(current.fromIso) - days * DAY_MS).toISOString()
  // A prior window reaching before the data floor is not comparable: every key would read as growth.
  const hasPrior = priorFrom !== null && priorFrom >= USAGE_DATA_FLOOR_ISO
  const from = hasPrior && priorFrom !== null ? priorFrom : current.fromIso
  const cells = await source.splitCells({
    fromIso: from,
    currentFromIso: current.fromIso,
    toIso: current.toIso,
    by: query.by,
    filters: query.filters,
  })
  return {
    window: { from: current.fromIso, to: current.toIso },
    prior: hasPrior && priorFrom !== null ? { from: priorFrom, to: current.fromIso } : null,
    ...foldSplit({ cells, lens: query.lens, top: query.top, hasPrior }),
  }
}

/** `/usage/rhythm`: the metric summed per weekday and hour in the zone `tz` (an unknown zone reads as UTC). */
export async function loadRhythm(
  { source, clock }: Ports,
  query: { range: UsageRange; metric: RhythmMetric; tz: string; filters: UsageFilters },
) {
  const { fromIso, toIso } = resolveRange(query.range, clock())
  const tz = safeTimeZone(query.tz)
  const raw = await source.rhythmCells({
    fromIso,
    toIso,
    tz,
    metric: query.metric,
    filters: query.filters,
  })
  const values = new Map(raw.map((r) => [`${r.dow}:${r.hour}`, r.value]))
  const cells = Array.from({ length: 7 * 24 }, (_, i) => {
    const dow = Math.floor(i / 24)
    const hour = i % 24
    return { dow, hour, value: values.get(`${dow}:${hour}`) ?? 0 }
  })
  return { tz, window: { from: fromIso, to: toIso }, cells }
}
