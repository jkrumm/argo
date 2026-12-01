import { laneSpills, snapshotOf, windowSummary, type QuotaWindow } from '../lib/routing.js'
import type { Clock } from '../ports/deps.js'
import type { UsageSource } from '../ports/usage.js'

/**
 * Quota series bucket width, widening with the window so a long range stays a few thousand points:
 * 15 min (the sampler's cadence) up to 72 h, 1 h up to 30 d, 1 d beyond.
 */
export function quotaBucketMinutes(hours: number): number {
  if (hours <= 72) return 15
  if (hours <= 720) return 60
  return 1440
}
/** A picks series up to this many hours is hourly, longer is daily. */
const HOURLY_PICKS_MAX_HOURS = 72

type Ports = { source: UsageSource; clock: Clock }

const epochToIso = (epoch: number): string => new Date(epoch * 1000).toISOString()

/** A Postgres timestamptz in string mode (`2026-10-26 10:00:00+00`) as the canonical ISO instant. */
const stringToIso = (value: string): string => new Date(value).toISOString()

const hoursAgo = (clock: Clock, hours: number): string =>
  new Date(clock().getTime() - hours * 3_600_000).toISOString()

export async function loadQuota(
  { source, clock }: Ports,
  { hours, accounts }: { hours: number; accounts: string[] | undefined },
) {
  const bucketMinutes = quotaBucketMinutes(hours)
  const { points, resets } = await source.quotaSeries({
    fromIso: hoursAgo(clock, hours),
    accounts,
    bucketMinutes,
  })

  const byAccount = new Map<
    string,
    Array<{ at: string; fiveHourPct: number | null; sevenDayPct: number | null }>
  >()
  for (const r of points) {
    const list = byAccount.get(r.account) ?? []
    list.push({
      at: epochToIso(r.epoch),
      fiveHourPct: r.fiveHourPct,
      sevenDayPct: r.sevenDayPct,
    })
    byAccount.set(r.account, list)
  }

  return {
    bucketMinutes,
    series: Array.from(byAccount, ([account, list]) => ({ account, points: list })),
    resets: resets.map((r) => ({ account: r.account, window: r.window, at: epochToIso(r.epoch) })),
  }
}

export async function loadLatestQuota(source: UsageSource, accounts: string[] | undefined) {
  const rows = await source.latestQuota(accounts)
  return {
    accounts: rows.map((r) => ({
      account: r.account,
      sampledAt: stringToIso(r.sampledAt),
      fiveHourPct: r.fiveHourPct === null ? null : Number(r.fiveHourPct),
      sevenDayPct: r.sevenDayPct === null ? null : Number(r.sevenDayPct),
      sevenDayResetsAt: r.sevenDayResetsAt === null ? null : stringToIso(r.sevenDayResetsAt),
      authOk: r.authOk ?? false,
    })),
  }
}

export async function loadPickSummary(
  { source, clock }: Ports,
  { hours, groupBy }: { hours: number; groupBy: 'picked' | 'reason' },
) {
  const bucketHours = hours <= HOURLY_PICKS_MAX_HOURS ? 1 : 24
  const { counts, series } = await source.pickSummary({
    fromIso: hoursAgo(clock, hours),
    bucketHours,
    groupBy,
  })

  const buckets = new Map<string, Record<string, number>>()
  const pickedKeys = new Set<string>()
  for (const r of series) {
    const at = epochToIso(r.epoch)
    const row = buckets.get(at) ?? {}
    row[r.key] = r.count
    buckets.set(at, row)
    pickedKeys.add(r.key)
  }

  return {
    total: counts.reduce((sum, c) => sum + c.count, 0),
    bucketHours,
    counts,
    lanes: laneSpills(counts),
    pickedKeys: Array.from(pickedKeys).toSorted(),
    series: Array.from(buckets, ([at, picks]) => ({ at, picks })),
  }
}

export async function loadPicks({ source, clock }: Ports, { hours }: { hours: number }) {
  const rows = await source.picks(hoursAgo(clock, hours))
  return {
    picks: rows.map((r) => ({
      ts: new Date(r.ts).toISOString(),
      lane: r.lane,
      picked: r.picked,
      reason: r.reason,
      stale: r.stale,
      snapshot: snapshotOf(r.snapshot),
    })),
  }
}

export async function loadQuotaWindows({ source, clock }: Ports, { hours }: { hours: number }) {
  const rows = await source.quotaWindows(hoursAgo(clock, hours))
  const iso = (v: string | Date | null) => (v === null ? null : new Date(v).toISOString())
  const windows: QuotaWindow[] = rows.map((r) => {
    const resetAt = iso(r.resetAt)!
    const firstPickAt = iso(r.firstPick)
    return {
      account: r.account,
      window: r.window,
      resetAt,
      pctAtReset: r.pct,
      unusedPct: r.pct === null ? null : Math.max(0, 100 - r.pct),
      lastSampleAt: iso(r.lastSample),
      firstPickAt,
      minutesToFirstPick:
        firstPickAt === null ? null : (Date.parse(firstPickAt) - Date.parse(resetAt)) / 60_000,
    }
  })
  return { windows, summary: windowSummary(windows) }
}
