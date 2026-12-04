import type { ActivityRecord, DailyMetric, GarminSource, GarminSync } from './garmin.js'

/**
 * An in-memory `GarminSource`: answers what it was given and records each call. `gate` holds every answer
 * until it resolves, so a test can look at a sync while it runs.
 */
export function fakeGarmin({
  metrics = [],
  activities = [],
  gate,
  failedDays = [],
  outage = false,
}: {
  metrics?: DailyMetric[]
  activities?: ActivityRecord[]
  gate?: Promise<void>
  /** Days whose endpoint call "failed": reported through `onCallFailed` when they fall in the window. */
  failedDays?: string[]
  /** Every daily call "failed": reported through `onOutage`. */
  outage?: boolean
} = {}) {
  const calls = {
    dailyMetrics: [] as Array<{ from: string; to: string }>,
    activities: [] as Array<{ from: string; to: string }>,
  }
  const source: GarminSource = {
    async dailyMetrics({ from, to, onCallFailed, onOutage }) {
      calls.dailyMetrics.push({ from, to })
      await gate
      for (const day of failedDays) if (day >= from && day <= to) onCallFailed?.(day)
      if (outage) onOutage?.(4)
      return metrics.filter((m) => m.date >= from && m.date <= to)
    },
    async activities({ from, to }) {
      calls.activities.push({ from, to })
      await gate
      return activities.filter((a) => a.date >= from && a.date <= to)
    },
  }
  return Object.assign(source, { calls })
}

/**
 * A sync that does nothing: `refresh` answers false (syncing is off), `run` finds nothing, no cron is scheduled.
 * A test of the real sync builds `createGarminSync` over `fakeGarmin()` itself (`serverApp`, `garmin-sync.server.test.ts`).
 */
export function fakeGarminSync(): GarminSync {
  return {
    refresh: () => false,
    run: async () => ({ errors: 0, message: 'fake', daysSynced: 0, activitiesSynced: 0 }),
    registerCron: () => [],
  }
}
