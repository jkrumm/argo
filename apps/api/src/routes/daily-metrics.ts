import { Elysia } from 'elysia'
import { z } from 'zod'
import { and, asc, count, desc, eq, gte, lte } from 'drizzle-orm'
import { db } from '../db/index.js'
import { dailyMetrics, syncControl } from '../db/schema.js'
import { refreshGarminSync } from '../cron/garmin-sync.js'
import { computeStats } from '../lib/formulas.js'
import { activityScore } from '../lib/garmin-formulas.js'
import { WindowQuerySchema, parseDateWindow } from '../lib/window.js'

const DailyMetricSchema = z.object({
  date: z.string(),
  steps: z.number().nullable(),
  distance_m: z.number().nullable(),
  total_kcal: z.number().nullable(),
  active_kcal: z.number().nullable(),
  floors_ascended: z.number().nullable(),
  moderate_intensity_min: z.number().nullable(),
  vigorous_intensity_min: z.number().nullable(),
  resting_hr: z.number().nullable(),
  max_hr: z.number().nullable(),
  min_hr: z.number().nullable(),
  hrv_last_night_avg: z.number().nullable(),
  hrv_last_night_5min_high: z.number().nullable(),
  hrv_weekly_avg: z.number().nullable(),
  hrv_status: z.string().nullable(),
  sleep_score: z.number().nullable(),
  sleep_duration_sec: z.number().nullable(),
  deep_sleep_sec: z.number().nullable(),
  light_sleep_sec: z.number().nullable(),
  rem_sleep_sec: z.number().nullable(),
  awake_sleep_sec: z.number().nullable(),
  avg_sleep_stress: z.number().nullable(),
  avg_sleep_hr: z.number().nullable(),
  avg_sleep_respiration: z.number().nullable(),
  avg_stress: z.number().nullable(),
  max_stress: z.number().nullable(),
  bb_highest: z.number().nullable(),
  bb_lowest: z.number().nullable(),
  bb_charged: z.number().nullable(),
  bb_drained: z.number().nullable(),
  avg_waking_respiration: z.number().nullable(),
  avg_spo2: z.number().nullable(),
  lowest_spo2: z.number().nullable(),
  vo2_max: z.number().nullable(),
  completed: z.number().nullable(),
  synced_at: z.string().nullable(),
})

const SyncStatusSchema = z.object({
  refresh_requested: z.boolean(),
  in_progress: z.boolean(),
  last_started_at: z.string().nullable(),
  last_completed_at: z.string().nullable(),
  last_status: z.string().nullable(),
  last_message: z.string().nullable(),
})

const MetricStatsSchema = z.object({
  current: z.number().nullable().describe('Most recent non-null value in window'),
  ma7: z
    .number()
    .nullable()
    .describe('Average of up to 7 most-recent non-null values; fewer when window < 7 days'),
  ma30: z
    .number()
    .nullable()
    .describe('Average of up to 30 most-recent non-null values; fewer when window < 30 days'),
  trend: z
    .enum(['up', 'down', 'flat'])
    .describe('up = ma7 > ma30 by >0.5%; down = ma7 < ma30 by >0.5%; flat = otherwise'),
})

const DailyMetricsSummarySchema = z.object({
  hrv: MetricStatsSchema.describe(
    'HRV last night avg (ms). Higher is generally better — trend "up" means improving recovery.',
  ),
  restingHr: MetricStatsSchema.describe(
    'Resting heart rate (bpm). Lower is generally better — trend "down" means improving fitness.',
  ),
  sleep: MetricStatsSchema.describe(
    'Sleep score (0–100). Higher is better — trend "up" means improving sleep quality.',
  ),
  stress: MetricStatsSchema.describe(
    'Average stress level (0–100). Lower is generally better — trend "down" means less stress.',
  ),
})

const DailyMetricsSeriesPointSchema = z.object({
  date: z.string().describe('YYYY-MM-DD'),
  hrv: z.number().nullable(),
  restingHr: z.number().nullable(),
  sleepScore: z.number().nullable(),
  stress: z.number().nullable(),
  steps: z.number().nullable(),
  activeKcal: z.number().nullable(),
  sleepDurationSec: z.number().nullable(),
  bbCharged: z.number().nullable(),
  bbDrained: z.number().nullable(),
  bbHighest: z.number().nullable(),
  bbLowest: z.number().nullable(),
  bbNet: z.number().nullable().describe('bb_charged − bb_drained (null if either component null)'),
  deepSleepSec: z.number().nullable(),
  lightSleepSec: z.number().nullable(),
  remSleepSec: z.number().nullable(),
  awakeSleepSec: z.number().nullable(),
  avgSleepStress: z.number().nullable(),
  vo2Max: z.number().nullable(),
  hrvWeeklyAvg: z.number().nullable(),
  maxHr: z.number().nullable(),
  activityScore: z
    .number()
    .nullable()
    .describe('Computed MET-min: vigorous×8 + moderate×4 + walking_steps×0.03'),
  vigorousIntensityMin: z.number().nullable(),
  moderateIntensityMin: z.number().nullable(),
})

async function readSyncStatus() {
  const [row] = await db.select().from(syncControl).where(eq(syncControl.id, 1))
  return {
    refresh_requested: Boolean(row?.refresh_requested),
    in_progress: Boolean(row?.in_progress),
    last_started_at: row?.last_started_at ?? null,
    last_completed_at: row?.last_completed_at ?? null,
    last_status: row?.last_status ?? null,
    last_message: row?.last_message ?? null,
  }
}

export function createRefreshRoute({
  refresh = refreshGarminSync,
  readStatus = readSyncStatus,
} = {}) {
  return new Elysia().post(
    '/refresh',
    async () => {
      const running = refresh()
      const status = await readStatus()
      // The run's own `in_progress=1` write may not have landed yet.
      return running ? { ...status, in_progress: true } : status
    },
    {
      response: SyncStatusSchema,
      detail: {
        tags: ['Garmin Health'],
        summary: 'Start an on-demand garmin-sync refresh',
        description:
          'Starts a Garmin import at once; while one is already running this starts no second one. Returns the sync-status row immediately (in_progress=true when a run is going); the import completes asynchronously — poll GET /daily-metrics/sync-status to wait for in_progress=false. Where syncing is switched off (no GARMIN_API_KEY or CRONS_ENABLED=false) nothing runs and the stored status is returned unchanged.',
        security: [{ BearerAuth: [] }],
      },
    },
  )
}

export const dailyMetricsRoutes = new Elysia({ prefix: '/daily-metrics' })
  .get(
    '/summary',
    async ({ query }) => {
      const { from: fromStr, to: toStr } = parseDateWindow(query)

      // Ordered most-recent-first so slice(0, N) gives the N most recent values
      const rows = await db
        .select({
          hrv_last_night_avg: dailyMetrics.hrv_last_night_avg,
          resting_hr: dailyMetrics.resting_hr,
          sleep_score: dailyMetrics.sleep_score,
          avg_stress: dailyMetrics.avg_stress,
        })
        .from(dailyMetrics)
        .where(and(gte(dailyMetrics.date, fromStr), lte(dailyMetrics.date, toStr)))
        .orderBy(desc(dailyMetrics.date))

      return {
        hrv: computeStats(rows.map((r) => r.hrv_last_night_avg)),
        restingHr: computeStats(rows.map((r) => r.resting_hr)),
        sleep: computeStats(rows.map((r) => r.sleep_score)),
        stress: computeStats(rows.map((r) => r.avg_stress)),
      }
    },
    {
      query: WindowQuerySchema,
      response: DailyMetricsSummarySchema,
      detail: {
        tags: ['Garmin Health'],
        summary: 'Daily metrics health summary',
        description:
          'Server-computed rolling stats for HRV, resting HR, sleep score, and stress. ' +
          'ma7 = average of the 7 most-recent non-null values in the window; ma30 = 30 most-recent. ' +
          'Trend: ma7 vs ma30 — if ma7 > ma30 by >0.5% → "up"; if ma7 < ma30 by >0.5% → "down"; else "flat". ' +
          'Accept `?window=7d|30d|90d|all` (default 30d) or `?from=YYYY-MM-DD&to=YYYY-MM-DD`. ' +
          'Example: GET /daily-metrics/summary?window=30d',
        security: [{ BearerAuth: [] }],
      },
    },
  )
  .get(
    '/series',
    async ({ query }) => {
      const { from: fromStr, to: toStr } = parseDateWindow(query)

      const rows = await db
        .select({
          date: dailyMetrics.date,
          hrv_last_night_avg: dailyMetrics.hrv_last_night_avg,
          resting_hr: dailyMetrics.resting_hr,
          sleep_score: dailyMetrics.sleep_score,
          avg_stress: dailyMetrics.avg_stress,
          steps: dailyMetrics.steps,
          active_kcal: dailyMetrics.active_kcal,
          sleep_duration_sec: dailyMetrics.sleep_duration_sec,
          bb_charged: dailyMetrics.bb_charged,
          bb_drained: dailyMetrics.bb_drained,
          bb_highest: dailyMetrics.bb_highest,
          bb_lowest: dailyMetrics.bb_lowest,
          deep_sleep_sec: dailyMetrics.deep_sleep_sec,
          light_sleep_sec: dailyMetrics.light_sleep_sec,
          rem_sleep_sec: dailyMetrics.rem_sleep_sec,
          awake_sleep_sec: dailyMetrics.awake_sleep_sec,
          avg_sleep_stress: dailyMetrics.avg_sleep_stress,
          vo2_max: dailyMetrics.vo2_max,
          hrv_weekly_avg: dailyMetrics.hrv_weekly_avg,
          max_hr: dailyMetrics.max_hr,
          moderate_intensity_min: dailyMetrics.moderate_intensity_min,
          vigorous_intensity_min: dailyMetrics.vigorous_intensity_min,
        })
        .from(dailyMetrics)
        .where(and(gte(dailyMetrics.date, fromStr), lte(dailyMetrics.date, toStr)))
        .orderBy(asc(dailyMetrics.date))

      return {
        points: rows.map((r) => ({
          date: r.date,
          hrv: r.hrv_last_night_avg,
          restingHr: r.resting_hr,
          sleepScore: r.sleep_score,
          stress: r.avg_stress,
          steps: r.steps,
          activeKcal: r.active_kcal,
          sleepDurationSec: r.sleep_duration_sec,
          bbCharged: r.bb_charged,
          bbDrained: r.bb_drained,
          bbHighest: r.bb_highest,
          bbLowest: r.bb_lowest,
          bbNet:
            r.bb_charged !== null && r.bb_drained !== null ? r.bb_charged - r.bb_drained : null,
          deepSleepSec: r.deep_sleep_sec,
          lightSleepSec: r.light_sleep_sec,
          remSleepSec: r.rem_sleep_sec,
          awakeSleepSec: r.awake_sleep_sec,
          avgSleepStress: r.avg_sleep_stress,
          vo2Max: r.vo2_max,
          hrvWeeklyAvg: r.hrv_weekly_avg,
          maxHr: r.max_hr,
          activityScore: activityScore({
            vigorousMin: r.vigorous_intensity_min,
            moderateMin: r.moderate_intensity_min,
            steps: r.steps,
          }),
          vigorousIntensityMin: r.vigorous_intensity_min,
          moderateIntensityMin: r.moderate_intensity_min,
        })),
      }
    },
    {
      query: WindowQuerySchema,
      response: z.object({ points: z.array(DailyMetricsSeriesPointSchema) }),
      detail: {
        tags: ['Garmin Health'],
        summary: 'Daily metrics time series',
        description:
          'One data point per day for charting HRV, resting HR, sleep score, stress, steps, active kcal, and sleep duration. ' +
          'Accept `?window=7d|30d|90d|all` (default 30d) or `?from=YYYY-MM-DD&to=YYYY-MM-DD`. ' +
          'Example: GET /daily-metrics/series?window=90d',
        security: [{ BearerAuth: [] }],
      },
    },
  )
  .get(
    '',
    async ({ query }) => {
      const page = query.page ?? 1
      const limit = query.limit ?? 50
      const order = query.order ?? 'desc'
      const offset = (page - 1) * limit

      const conds = []
      if (query.dateFrom) conds.push(gte(dailyMetrics.date, query.dateFrom))
      if (query.dateTo) conds.push(lte(dailyMetrics.date, query.dateTo))
      const where = conds.length > 0 ? and(...conds) : undefined

      const [rows, countResult] = await Promise.all([
        db
          .select()
          .from(dailyMetrics)
          .where(where)
          .orderBy(order === 'desc' ? desc(dailyMetrics.date) : asc(dailyMetrics.date))
          .limit(limit)
          .offset(offset),
        db.select({ count: count() }).from(dailyMetrics).where(where),
      ])

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return { data: rows as any, total: Number(countResult[0]?.count ?? 0) }
    },
    {
      query: z.object({
        page: z.coerce.number().int().min(1).default(1).optional(),
        limit: z.coerce.number().int().min(1).max(200).default(50).optional(),
        order: z.enum(['asc', 'desc']).default('desc').optional(),
        dateFrom: z.string().optional(),
        dateTo: z.string().optional(),
      }),
      response: z.object({
        data: z.array(DailyMetricSchema),
        total: z.number().int(),
      }),
      detail: {
        tags: ['Garmin Health'],
        summary: 'List daily Garmin metrics',
        description:
          'Returns paginated daily Garmin metric rows — one row per day with the full snapshot (steps, HRV, sleep stages, body battery, intensity minutes, etc.). For computed rolling stats use GET /daily-metrics/summary; for charting-friendly per-day series use GET /daily-metrics/series. `page` is 1-indexed, `limit` ≤ 200. Filter by dateFrom/dateTo (YYYY-MM-DD). Ordered by date descending by default.',
        security: [{ BearerAuth: [] }],
      },
    },
  )
  .get('/sync-status', async () => readSyncStatus(), {
    response: SyncStatusSchema,
    detail: {
      tags: ['Garmin Health'],
      summary: 'Get garmin-sync state',
      description:
        'Returns the state of garmin-sync: whether a sync is currently running (in_progress), and timestamps + status of the last run. A sync runs every 6 hours and on POST /daily-metrics/refresh, which starts it at once; refresh_requested is no longer queued and stays false. Use this to gate UI buttons or to verify a refresh actually ran.',
      security: [{ BearerAuth: [] }],
    },
  })
  .use(createRefreshRoute())
