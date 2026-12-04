import { Cron } from 'croner'
import { and, count, eq, gte, inArray } from 'drizzle-orm'
import type { Db } from '../db/index.js'
import { dailyMetrics, garminActivities, syncControl } from '../db/schema.js'
import type { Config } from '../env.js'
import { addDays, localDate } from '../lib/local-date.js'
import type { Clock, Logger } from '../ports/deps.js'
import type {
  ActivityRecord,
  DailyMetric,
  GarminSource,
  GarminSync,
  GarminSyncResult,
} from '../ports/garmin.js'
import { cronOptions, fireTick } from './traced-tick.js'

export type { GarminSyncResult }

/**
 * Start of the daily-metrics fetch: the oldest day of the backfill window that is not completed
 * (a missing row counts), but never later than yesterday, whose late corrections must still land.
 */
export function dailyFetchFrom({
  today,
  backfillDays,
  completed,
}: {
  today: string
  backfillDays: number
  completed: ReadonlySet<string>
}): string {
  const yesterday = addDays(today, -1)
  let from = addDays(today, -backfillDays)
  while (from < yesterday && completed.has(from)) from = addDays(from, 1)
  return from < yesterday ? from : yesterday
}

type SyncGuardDeps = {
  begin: () => Promise<void>
  finish: (result: GarminSyncResult) => Promise<void>
  log: Pick<Logger, 'error'>
}

/**
 * Single-flight guard around one sync run. The in-memory flag and the DB `in_progress`
 * flag are always reset (`finish` runs in `finally`), even when `begin` or `fn` throws.
 */
export function createSyncGuard(deps: SyncGuardDeps) {
  let inProgress = false
  const run = async (fn: () => Promise<GarminSyncResult>): Promise<GarminSyncResult> => {
    if (inProgress) {
      return {
        errors: 0,
        message: 'already in progress',
        daysSynced: 0,
        activitiesSynced: 0,
      }
    }
    inProgress = true
    let result: GarminSyncResult = {
      errors: 1,
      message: 'failed before completion',
      daysSynced: 0,
      activitiesSynced: 0,
    }
    try {
      await deps.begin()
      result = await fn()
      return result
    } catch (e) {
      result = { ...result, message: `failed: ${(e as Error).message}` }
      throw e
    } finally {
      try {
        await deps.finish(result)
      } catch (e) {
        deps.log.error('[garmin-sync] closing sync_control update failed', e)
      }
      inProgress = false
    }
  }
  /** True from the call that starts a run (synchronously) until its `finish` has settled. */
  return Object.assign(run, { isRunning: () => inProgress })
}

type RefreshDeps = {
  enabled: boolean
  isRunning: () => boolean
  sync: () => Promise<GarminSyncResult>
}

/**
 * The on-demand trigger: starts a sync in the background unless one is running, and returns
 * whether one is running now. `enabled=false` (no API key, crons off) never syncs.
 */
export function createGarminRefresh({ enabled, isRunning, sync }: RefreshDeps) {
  return (): boolean => {
    if (!enabled) return false
    // Its own root span, like a cron tick: the run outlives the request that asked for it.
    if (!isRunning()) fireTick('cron.garmin-sync.manual-refresh', {}, sync)
    return isRunning()
  }
}

/**
 * The sync of the process, built once by the composition root: the cron job and `POST /daily-metrics/refresh`
 * go through the same single-flight guard and the same `GarminSource`.
 */
export function createGarminSync({
  db,
  garmin,
  config,
  clock,
  log,
}: {
  db: Db
  garmin: GarminSource
  config: Pick<
    Config,
    | 'GARMIN_API_KEY'
    | 'CRONS_ENABLED'
    | 'GARMIN_BACKFILL_DAYS'
    | 'GARMIN_ACTIVITIES_INITIAL_BACKFILL_DAYS'
    | 'GARMIN_HEARTBEAT_URL'
  >
  clock: Clock
  log: Logger
}): GarminSync {
  const BACKFILL_DAYS = config.GARMIN_BACKFILL_DAYS
  const ACTIVITIES_INITIAL_BACKFILL_DAYS = config.GARMIN_ACTIVITIES_INITIAL_BACKFILL_DAYS
  const HEARTBEAT_URL = config.GARMIN_HEARTBEAT_URL

  function isoNow(): string {
    return clock()
      .toISOString()
      .replace(/\.\d+Z$/, 'Z')
  }

  function isDayComplete(targetDate: string): boolean {
    const dayEnd = new Date(`${targetDate}T00:00:00Z`)
    dayEnd.setUTCDate(dayEnd.getUTCDate() + 1)
    return clock().getTime() - dayEnd.getTime() >= 6 * 60 * 60 * 1000
  }

  async function pingHeartbeat(status: 'up' | 'down', msg: string): Promise<void> {
    if (!HEARTBEAT_URL) return
    try {
      const url = `${HEARTBEAT_URL}?status=${status}&msg=${encodeURIComponent(msg)}`
      // Plain fetch on purpose: the push URL carries the secret token, and tracedFetch records the full URL on its span.
      await fetch(url, { signal: AbortSignal.timeout(10_000) })
    } catch (e) {
      // eslint-disable-next-line no-console
      console.warn('[garmin-sync] heartbeat ping failed:', e)
    }
  }

  async function ensureControlRow(): Promise<void> {
    const [row] = await db.select().from(syncControl).where(eq(syncControl.id, 1))
    if (!row) {
      await db.insert(syncControl).values({ id: 1 })
    }
  }

  async function upsertDailyMetric(metric: DailyMetric): Promise<void> {
    const completed = isDayComplete(metric.date) ? 1 : 0
    const synced_at = isoNow()
    const [existing] = await db
      .select()
      .from(dailyMetrics)
      .where(eq(dailyMetrics.date, metric.date))

    if (!existing) {
      await db.insert(dailyMetrics).values({ ...metric, completed, synced_at })
      return
    }

    // Only overwrite with non-null values; preserve existing non-null fields.
    const updates: Record<string, unknown> = { synced_at, completed }
    for (const [k, v] of Object.entries(metric)) {
      if (k === 'date') continue
      if (v !== null && v !== undefined) updates[k] = v
    }
    await db.update(dailyMetrics).set(updates).where(eq(dailyMetrics.date, metric.date))
  }

  async function upsertActivities(records: ActivityRecord[]): Promise<number> {
    if (records.length === 0) return 0
    const synced_at = isoNow()
    for (const r of records) {
      await db
        .insert(garminActivities)
        .values({ ...r, synced_at })
        .onConflictDoUpdate({
          target: garminActivities.activity_id,
          set: { ...r, synced_at },
        })
    }
    return records.length
  }

  const guardedSync = createSyncGuard({
    log,
    begin: async () => {
      await db
        .update(syncControl)
        .set({
          in_progress: 1,
          last_started_at: isoNow(),
          refresh_requested: 0,
        })
        .where(eq(syncControl.id, 1))
    },
    finish: async (result) => {
      await db
        .update(syncControl)
        .set({
          in_progress: 0,
          last_completed_at: isoNow(),
          last_status: result.errors === 0 ? 'ok' : 'error',
          last_message: result.message,
        })
        .where(eq(syncControl.id, 1))
      await pingHeartbeat(result.errors === 0 ? 'up' : 'down', result.message)
    },
  })

  /** A killed process leaves its flags behind; nothing runs at boot, so clear them. */
  async function resetStaleFlags(): Promise<void> {
    await db
      .update(syncControl)
      .set({ in_progress: 0, refresh_requested: 0 })
      .where(eq(syncControl.id, 1))
  }

  async function syncOnce(reason: string): Promise<GarminSyncResult> {
    log.info(`[garmin-sync] starting (reason=${reason}, backfill=${BACKFILL_DAYS}d)`)
    let errors = 0
    let daysSynced = 0
    let activitiesSynced = 0
    let activitiesMsg = ''

    const today = localDate(clock())

    try {
      const completedRows = await db
        .select({ date: dailyMetrics.date })
        .from(dailyMetrics)
        .where(
          and(
            gte(dailyMetrics.date, addDays(today, -BACKFILL_DAYS)),
            eq(dailyMetrics.completed, 1),
          ),
        )
      const failedDays = new Set<string>()
      const metrics = await garmin.dailyMetrics({
        from: dailyFetchFrom({
          today,
          backfillDays: BACKFILL_DAYS,
          completed: new Set(completedRows.map((r) => r.date)),
        }),
        to: today,
        onCallFailed: (date) => failedDays.add(date),
        onOutage: (failedCalls) => {
          errors += 1
          log.error(`[garmin-sync] all ${failedCalls} daily-metrics calls failed`)
        },
      })
      for (const m of metrics) {
        try {
          await upsertDailyMetric(m)
          daysSynced += 1
        } catch (e) {
          errors += 1
          log.error(`[garmin-sync] upsert ${m.date} failed`, e)
        }
      }
      // A completed day is not fetched again, so one with a failed endpoint call is reopened,
      // also when every call failed and it yielded no metric.
      if (failedDays.size > 0) {
        await db
          .update(dailyMetrics)
          .set({ completed: 0 })
          .where(inArray(dailyMetrics.date, [...failedDays]))
      }
    } catch (e) {
      errors += 1
      log.error('[garmin-sync] daily-metrics fetch failed', e)
    }

    // Activities — wider window if table is empty.
    try {
      const [{ total } = { total: 0 }] = await db.select({ total: count() }).from(garminActivities)
      const windowDays = total === 0 ? ACTIVITIES_INITIAL_BACKFILL_DAYS : BACKFILL_DAYS
      const records = await garmin.activities({
        from: addDays(today, -windowDays),
        to: today,
      })
      activitiesSynced = await upsertActivities(records)
      activitiesMsg = `window=${windowDays}d records=${activitiesSynced}${total === 0 ? ' (initial)' : ''}`
    } catch (e) {
      errors += 1
      activitiesMsg = `error: ${(e as Error).message}`
      log.error('[garmin-sync] activities fetch failed', e)
    }

    const message = `synced=${daysSynced} errors=${errors} activities[${activitiesMsg}]`
    log.info(`[garmin-sync] done: ${message}`)

    return { errors, message, daysSynced, activitiesSynced }
  }

  const run = (reason: string) => guardedSync(() => syncOnce(reason))

  const refresh = createGarminRefresh({
    enabled: Boolean(config.GARMIN_API_KEY) && config.CRONS_ENABLED,
    isRunning: guardedSync.isRunning,
    sync: () => run('manual-refresh'),
  })

  function registerCron(): Cron[] {
    if (!config.GARMIN_API_KEY) {
      log.warn('[garmin-sync] GARMIN_API_KEY not set — cron disabled')
      return []
    }

    ensureControlRow()
      .then(resetStaleFlags)
      .catch((e) => log.error('[garmin-sync] control row init failed', e))

    // Scheduled sync every 6h. Each tick is a fresh root trace via ROOT_CONTEXT —
    // without detachment, croner's timer-based scheduling could chain ticks together.
    const scheduled = new Cron('0 */6 * * *', cronOptions('garmin-sync'), () => {
      fireTick('cron.garmin-sync.scheduled', { 'cron.schedule': '0 */6 * * *' }, () =>
        run('scheduled'),
      )
    })

    log.info('[garmin-sync] cron registered (every 6h)')
    return [scheduled]
  }

  return { refresh, run, registerCron }
}
