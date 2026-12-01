import { resolveRange, type UsageRange } from '../lib/usage-query.js'
import type { Clock } from '../ports/deps.js'
import type { UsageFilters, UsageSource } from '../ports/usage.js'

/** Group key the timeseries `top=N` fold sums the tail into. */
const FOLD_KEY = 'other'

type Ports = { source: UsageSource; clock: Clock }

export async function loadSummary(source: UsageSource) {
  return source.summary()
}

export interface TimeseriesParams {
  range: UsageRange
  grain: 'hour' | 'day' | 'week'
  metric: string
  groupBy: string
  top: number | undefined
  filters: UsageFilters
}

/** `/usage/timeseries`: the zero-filled bucket grid of one metric, optionally grouped and folded to the top N keys. */
export async function loadTimeseries(
  { source, clock }: Ports,
  { range, grain, metric, groupBy, top, filters }: TimeseriesParams,
) {
  // Hour grain reads at most 30 days: a 90 d or all-time hourly series is thousands of buckets.
  const { fromIso, toIso } = resolveRange(
    grain === 'hour' && (range === '90d' || range === 'all') ? '30d' : range,
    clock(),
  )
  const rows = await source.timeseries({ fromIso, toIso, grain, metric, groupBy, filters })
  const defaultsToZero =
    metric !== 'latency_p95' && metric !== 'cache_ratio' && metric !== 'error_rate'

  if (groupBy === 'none') {
    const buckets = rows.map((r) => ({
      bucket: r.bucket,
      groups: {
        value:
          r.value !== null && r.value !== undefined ? Number(r.value) : defaultsToZero ? 0 : null,
      } as Record<string, number | null>,
    }))
    return { buckets, groupKeys: ['value'] as string[] }
  }

  const bucketMap = new Map<string, Map<string, number | null>>()
  const groupKeyTotals = new Map<string, number>()
  const allGroupKeys = new Set<string>()

  for (const r of rows) {
    const bucket = r.bucket
    const groupKey = r.groupKey ?? '(unset)'

    if (!bucketMap.has(bucket)) {
      bucketMap.set(bucket, new Map())
    }
    const groups = bucketMap.get(bucket)!

    if (
      (r.groupKey === null || r.groupKey === undefined) &&
      (r.value === null || r.value === undefined)
    ) {
      continue
    }

    const value =
      r.value !== null && r.value !== undefined ? Number(r.value) : defaultsToZero ? 0 : null
    groups.set(groupKey, value)
    allGroupKeys.add(groupKey)
    groupKeyTotals.set(groupKey, (groupKeyTotals.get(groupKey) ?? 0) + (value ?? 0))
  }

  let sortedGroupKeys = Array.from(allGroupKeys).toSorted(
    (a, b) => (groupKeyTotals.get(b) ?? 0) - (groupKeyTotals.get(a) ?? 0),
  )

  // Server-side fold: keep the top N keys by range total, sum the rest into `other`. Only for
  // additive metrics; a ratio or percentile cannot be summed.
  if (top !== undefined && defaultsToZero && sortedGroupKeys.length > top) {
    const kept = new Set(sortedGroupKeys.slice(0, top))
    for (const groups of bucketMap.values()) {
      let rest = 0
      for (const [key, value] of groups) {
        if (kept.has(key)) continue
        rest += value ?? 0
        groups.delete(key)
      }
      groups.set(FOLD_KEY, (groups.get(FOLD_KEY) ?? 0) + rest)
    }
    sortedGroupKeys = [...kept, FOLD_KEY]
  }

  const buckets = Array.from(bucketMap.keys())
    .toSorted()
    .map((bucket) => {
      const groups = bucketMap.get(bucket)!
      const filled: Record<string, number | null> = {}
      for (const gk of sortedGroupKeys) {
        filled[gk] = groups.has(gk) ? groups.get(gk)! : defaultsToZero ? 0 : null
      }
      return { bucket, groups: filled }
    })

  return { buckets, groupKeys: sortedGroupKeys }
}
