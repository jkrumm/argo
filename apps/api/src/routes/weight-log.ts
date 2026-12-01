import { Elysia } from 'elysia'
import { z } from 'zod'
import { asc, desc, gte, lte, and } from 'drizzle-orm'
import type { AppDeps } from '../ports/deps.js'
import { weightLog } from '../db/schema.js'
import { computeStats, foldWeightByDate } from '../lib/formulas.js'
import { trailingRateKgPerWeek, classifyWeightPhase } from '../lib/strength-formulas.js'
import { WindowQuerySchema, parseDateWindow } from '../lib/window.js'

const WeightLogSummarySchema = z.object({
  current: z
    .number()
    .nullable()
    .describe(
      "Most recent day in window (kg). Multiple weigh-ins on that day are averaged, so this is the day's value rather than one raw entry.",
    ),
  ma7: z
    .number()
    .nullable()
    .describe('Average of up to 7 most-recent entries; fewer when window < 7 entries'),
  ma30: z
    .number()
    .nullable()
    .describe('Average of up to 30 most-recent entries; fewer when window < 30 entries'),
  trend: z
    .enum(['up', 'down', 'flat'])
    .describe(
      'up = ma7 > ma30 by >0.5% (gaining); down = ma7 < ma30 by >0.5% (losing); flat = otherwise',
    ),
  weeklyDelta: z
    .number()
    .nullable()
    .describe(
      'Weight change (kg) between most recent and oldest entry in last 7 entries. Positive = gaining.',
    ),
  monthlyDelta: z
    .number()
    .nullable()
    .describe(
      'Weight change (kg) between most recent and oldest entry in last 30 entries. Positive = gaining.',
    ),
  kgPerWeek: z
    .number()
    .nullable()
    .describe('Trailing 28-day linear-regression rate of weight change (kg/week).'),
  phase: z
    .enum(['losing', 'gaining', 'maintaining'])
    .describe('Classification of |kgPerWeek|: <0.1 maintenance, else losing or gaining.'),
  intensity: z
    .string()
    .describe(
      'Intensity tier label — e.g. "Lean cut", "Standard bulk", "Maintenance", "Aggressive cut".',
    ),
})

export function createWeightLogRoutes({ db, clock }: Pick<AppDeps, 'db' | 'clock'>) {
  return new Elysia({ prefix: '/weight-log' })
    .get(
      '/summary',
      async ({ query }) => {
        const { from: fromStr, to: toStr } = parseDateWindow(query, clock())

        // Most-recent-first for computeStats
        const rawRows = await db
          .select({ date: weightLog.date, weight_kg: weightLog.weight_kg })
          .from(weightLog)
          .where(and(gte(weightLog.date, fromStr), lte(weightLog.date, toStr)))
          .orderBy(desc(weightLog.date))

        // Fold same-date weigh-ins BEFORE any stat is derived — computeStats,
        // weeklyDelta/monthlyDelta and trailingRateKgPerWeek all slice this list
        // positionally (most-recent-first), so an un-folded duplicate date would
        // double-weight that day in every moving average and delta.
        const rows = foldWeightByDate(rawRows)

        if (rows.length === 0) {
          return {
            current: null,
            ma7: null,
            ma30: null,
            trend: 'flat' as const,
            weeklyDelta: null,
            monthlyDelta: null,
            kgPerWeek: null,
            phase: 'maintaining' as const,
            intensity: 'No trend',
          }
        }

        const stats = computeStats(rows.map((r) => r.weight_kg))

        const last7 = rows.slice(0, 7)
        const weeklyDelta =
          last7.length >= 2
            ? Math.round((last7[0]!.weight_kg - last7[last7.length - 1]!.weight_kg) * 10) / 10
            : null

        const last30 = rows.slice(0, 30)
        const monthlyDelta =
          last30.length >= 2
            ? Math.round((last30[0]!.weight_kg - last30[last30.length - 1]!.weight_kg) * 10) / 10
            : null

        const rate = trailingRateKgPerWeek(
          rows.map((r) => ({ date: r.date, weight_kg: r.weight_kg })),
        )
        const { phase, intensity } = classifyWeightPhase(rate)
        const kgPerWeek = rate !== null ? Math.round(rate * 100) / 100 : null

        return { ...stats, weeklyDelta, monthlyDelta, kgPerWeek, phase, intensity }
      },
      {
        query: WindowQuerySchema,
        response: WeightLogSummarySchema,
        detail: {
          tags: ['Garmin Health'],
          summary: 'Body weight summary',
          description:
            'Server-computed rolling weight stats, folded to one entry per calendar day ' +
            '(same-day weigh-ins are averaged) before any average or delta is computed. ' +
            'ma7/ma30 = average of most-recent 7/30 daily entries. ' +
            'weeklyDelta = latest − oldest within last 7 daily entries (positive = gaining). ' +
            'monthlyDelta = latest − oldest within last 30 daily entries. ' +
            'Trend: ma7 vs ma30 — up >0.5% = gaining, down >0.5% = losing. ' +
            'Accept `?window=7d|30d|90d|all` (default 30d) or `?from=YYYY-MM-DD&to=YYYY-MM-DD`. ' +
            'Example: GET /weight-log/summary?window=90d',
          security: [{ BearerAuth: [] }],
        },
      },
    )
    .get(
      '/series',
      async ({ query }) => {
        const { from: fromStr, to: toStr } = parseDateWindow(query, clock())

        const rawRows = await db
          .select({ date: weightLog.date, weight_kg: weightLog.weight_kg })
          .from(weightLog)
          .where(and(gte(weightLog.date, fromStr), lte(weightLog.date, toStr)))
          .orderBy(asc(weightLog.date))

        // Multiple weigh-ins on the same calendar day are averaged into one point —
        // `weightLog` has no unique index on `date`, and without this fold two
        // same-day rows would silently collapse onto one x position in the chart
        // (last write wins) with no error or warning.
        const points = foldWeightByDate(rawRows).map((r) => ({
          date: r.date,
          weightKg: r.weight_kg,
        }))

        return { points }
      },
      {
        query: WindowQuerySchema,
        response: z.object({
          points: z.array(
            z.object({
              date: z.string().describe('YYYY-MM-DD'),
              weightKg: z.number(),
            }),
          ),
        }),
        detail: {
          tags: ['Garmin Health'],
          summary: 'Body weight time series',
          description:
            'One data point per calendar day for charting weight trends — multiple same-day ' +
            'entries are averaged into a single point. ' +
            'Accept `?window=7d|30d|90d|all` (default 30d) or `?from=YYYY-MM-DD&to=YYYY-MM-DD`. ' +
            'Example: GET /weight-log/series?window=all',
          security: [{ BearerAuth: [] }],
        },
      },
    )
    .post(
      '',
      async ({ body, set }) => {
        const [result] = await db
          .insert(weightLog)
          .values({ date: body.date, weight_kg: body.weight_kg })
          .onConflictDoUpdate({ target: weightLog.date, set: { weight_kg: body.weight_kg } })
          .returning({ id: weightLog.id })
        set.status = 201
        return { id: result!.id }
      },
      {
        body: z.object({
          date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          weight_kg: z.number().min(30).max(300),
        }),
        response: { 201: z.object({ id: z.number() }) },
        detail: {
          tags: ['Garmin Health'],
          summary: 'Add or replace a weight entry',
          description:
            'Records a body-weight measurement for the given day. `date` is YYYY-MM-DD, `weight_kg` is 30–300. ' +
            'If an entry already exists for that date, its weight is overwritten and the existing row id is returned ' +
            '(one entry per day; later submits replace earlier ones). Otherwise a new row is inserted and its id returned.',
          security: [{ BearerAuth: [] }],
        },
      },
    )
}
