/**
 * Strength-tracker summary endpoints.
 *
 * Pure read endpoints under `/workouts/summary/*` that consume
 * `apps/api/src/lib/strength-formulas.ts`. Kept in a separate file from the
 * CRUD workouts routes so this 12-endpoint surface can grow independently.
 */

import { Elysia } from 'elysia'
import { z } from 'zod'
import {
  alignmentMatrix,
  compositeSeries,
  deloadVerdict,
  personalRecords,
  readinessSeries,
  relativeProgression,
  sparklines,
  strengthHeroes,
  strengthSeriesDetailed,
  trainingLoad,
  weeklyVolume,
} from '../app/strength/analytics.js'
import { WindowQuerySchema } from '../lib/window.js'
import type { AppDeps } from '../ports/deps.js'

const DEFAULT_EXERCISES = ['bench_press', 'deadlift', 'squat', 'pull_ups']

// Elysia's query parser splits comma-separated values into an array, so accept both shapes.
const ExercisesField = z
  .union([z.string(), z.array(z.string())])
  .optional()
  .describe('Comma-separated exercise IDs; default: bench_press,deadlift,squat,pull_ups')

const ExercisesQuerySchema = WindowQuerySchema.extend({ exercises: ExercisesField })

const ExercisesOnlyQuerySchema = z.object({ exercises: ExercisesField })

function parseExercises(s: string | string[] | undefined): string[] {
  if (Array.isArray(s)) return s.filter(Boolean)
  return (s ?? DEFAULT_EXERCISES.join(',')).split(',').filter(Boolean)
}

// ─── Zod schemas ─────────────────────────────────────────────────────────────

const AcwrZoneEnum = z.enum(['undertrained', 'optimal', 'caution', 'danger'])
const StrengthDirectionEnum = z.enum(['improving', 'stable', 'declining'])
const MomentumSignEnum = z.enum(['accelerating', 'linear', 'decelerating'])
const VerdictEnum = z.enum(['Quality', 'Adequate', 'Poor'])
const DragComponentEnum = z.enum(['INOL', 'ACWR', 'Volume'])
const RatioStatusEnum = z.enum(['balanced', 'imbalanced', 'critical'])
const ReadinessVerdictEnum = z.enum(['Push', 'Normal', 'Rest'])
const MetricKeyEnum = z.enum([
  'max_weight',
  'estimated_1rm',
  'total_volume',
  'total_reps',
  'work_sets',
  'avg_intensity',
])
const MetricUnitEnum = z.enum(['kg', 'reps', 'sets', '%'])
const RecoveryRowEnum = z.enum(['high', 'normal', 'low'])
const AcwrColEnum = z.enum(['under', 'optimal', 'caution'])
const VerdictTypeEnum = z.enum(['good', 'warn', 'bad'])
const DeloadVerdictEnum = z.enum(['deload', 'monitor', 'progress'])

const RatioPairSchema = z.object({
  label: z.string(),
  ratio: z.number().nullable(),
  range: z.tuple([z.number(), z.number()]),
  status: RatioStatusEnum.nullable(),
  scaleMax: z.number(),
})

const BestSetSchema = z
  .object({
    weight_kg: z.number(),
    reps: z.number().int(),
    e1rm: z.number(),
  })
  .nullable()

const DetailedPointSchema = z.object({
  date: z.string(),
  e1rm: z.number().nullable(),
  ma30: z.number().nullable(),
  volume: z.number(),
  maxWeight: z.number(),
  inol: z.number().nullable(),
  bestSet: BestSetSchema,
})

const WeeklyVolumePointSchema = z.object({
  date: z.string(),
  warmup: z.number(),
  work: z.number(),
  drop: z.number(),
  amrap: z.number(),
  total: z.number(),
  ma: z.number().nullable(),
})

const TrainingLoadPointSchema = z.object({
  date: z.string(),
  acute: z.number(),
  chronic: z.number(),
  acwr: z.number().nullable(),
  zone: AcwrZoneEnum.nullable(),
})

const CompositePointSchema = z.object({
  date: z.string(),
  velocityRaw: z.number().nullable(),
  tonnageGrowthRaw: z.number().nullable(),
  inolRaw: z.number().nullable(),
  velocityZ: z.number().nullable(),
  tonnageGrowthZ: z.number().nullable(),
  inolZ: z.number().nullable(),
  velocityZma: z.number().nullable(),
  tonnageGrowthZma: z.number().nullable(),
  inolZma: z.number().nullable(),
})

const PRRecordSchema = z.object({
  date: z.string(),
  exercise_id: z.string(),
  exercise_name: z.string(),
  metric: MetricKeyEnum,
  value: z.number(),
  unit: MetricUnitEnum,
})

const SparklineRowSchema = z.object({
  exercise_id: z.string(),
  exercise_name: z.string(),
  e1rm: z.array(z.number()),
  volume: z.array(z.number()),
  inol: z.array(z.number()),
  vel: z.number().nullable(),
  dir: StrengthDirectionEnum,
})

const ReadinessPointSchema = z.object({
  date: z.string(),
  readiness: z.number().nullable(),
  garminRecovery: z.number().nullable(),
  fatigueDept: z.number(),
  driver: z.string().nullable(),
})

const AlignmentCellSchema = z.object({
  recoveryRow: RecoveryRowEnum,
  acwrCol: AcwrColEnum,
  verdict: z.string(),
  verdictType: VerdictTypeEnum,
  dates: z.array(z.string()),
  count: z.number().int(),
  isToday: z.boolean(),
})

const HeroesResponseSchema = z.object({
  strengthDirection: z.object({
    direction: StrengthDirectionEnum,
    leaderExercise: z.string().nullable(),
    leaderVelocityPctPerMonth: z.number().nullable(),
    momentumSign: MomentumSignEnum,
  }),
  loadQuality: z.object({
    score: z.number(),
    verdict: VerdictEnum,
    dragComponent: DragComponentEnum.nullable(),
    latestInol: z.number().nullable(),
    latestAcwr: z.number().nullable(),
  }),
  balance: z.object({
    status: RatioStatusEnum.nullable(),
    worstPair: z
      .object({
        label: z.string(),
        ratio: z.number(),
        range: z.tuple([z.number(), z.number()]),
        scaleMax: z.number(),
      })
      .nullable(),
    ratios: z.array(RatioPairSchema),
  }),
  readiness: z
    .object({
      score: z.number().nullable(),
      verdict: ReadinessVerdictEnum,
      driver: z.string().nullable(),
    })
    .nullable(),
})

// ─── Routes ──────────────────────────────────────────────────────────────────

const selection = (query: z.infer<typeof ExercisesQuerySchema>) => ({
  window: query,
  exerciseIds: parseExercises(query.exercises),
})

export function createStrengthRoutes(deps: Pick<AppDeps, 'workouts' | 'body' | 'clock'>) {
  return new Elysia({ prefix: '/workouts' })
    .get('/summary/heroes', ({ query }) => strengthHeroes(deps, selection(query)), {
      query: ExercisesQuerySchema,
      response: HeroesResponseSchema,
      detail: {
        tags: ['Strength'],
        summary: 'Strength tracker hero composites',
        description:
          'Composite hero metrics: strength direction, load quality, balance ratios, and readiness ' +
          '(readiness is null when fewer than 7 daily-metric rows in the last 90 days). ' +
          'Accepts `?exercises=` comma list (default bench_press,deadlift,squat,pull_ups) and standard window params.',
        security: [{ BearerAuth: [] }],
      },
    })
    .get(
      '/summary/series-detailed',
      ({ query }) => strengthSeriesDetailed(deps, selection(query)),
      {
        query: ExercisesQuerySchema,
        response: z.object({
          byExercise: z.array(
            z.object({
              exercise_id: z.string(),
              exercise_name: z.string(),
              points: z.array(DetailedPointSchema),
            }),
          ),
        }),
        detail: {
          tags: ['Strength'],
          summary: 'Per-exercise detailed strength series',
          description:
            'Per session: e1RM, date-based 30-day MA, INOL, max weight, best set, volume. ' +
            'Mirrors the old buildOneRmChartData + INOL chart + best-set tooltip in a single payload.',
          security: [{ BearerAuth: [] }],
        },
      },
    )
    .get('/summary/weekly-volume', ({ query }) => weeklyVolume(deps, selection(query)), {
      query: ExercisesQuerySchema,
      response: z.object({
        byExercise: z.array(
          z.object({
            exercise_id: z.string(),
            exercise_name: z.string(),
            landmarks: z.object({ mev: z.number(), mav: z.number(), mrv: z.number() }),
            points: z.array(WeeklyVolumePointSchema),
          }),
        ),
      }),
      detail: {
        tags: ['Strength'],
        summary: 'Per-exercise weekly volume breakdown + MEV/MAV/MRV landmarks',
        description:
          'Weekly tonnage broken down by set_type (warmup/work/drop/amrap) with a 4-week trailing MA. ' +
          'Landmarks (MEV/MAV/MRV) are p25/p50/p90 of the trailing 90 days of weekly tonnage.',
        security: [{ BearerAuth: [] }],
      },
    })
    .get('/summary/training-load', ({ query }) => trainingLoad(deps, selection(query)), {
      query: ExercisesQuerySchema,
      response: z.object({
        byExercise: z.array(
          z.object({
            exercise_id: z.string(),
            exercise_name: z.string(),
            points: z.array(TrainingLoadPointSchema),
          }),
        ),
      }),
      detail: {
        tags: ['Strength'],
        summary: 'Per-exercise ACWR training-load series',
        description:
          'ACWR = EWMA(4) / EWMA(16) of weekly tonnage per exercise. Zones: undertrained (<0.8), optimal ' +
          '(0.8..1.3), caution (1.3..1.5), danger (>1.5).',
        security: [{ BearerAuth: [] }],
      },
    })
    .get(
      '/summary/records',
      ({ query }) => personalRecords(deps, { ...selection(query), metric: query.metric }),
      {
        query: ExercisesQuerySchema.extend({
          metric: z
            .enum(['all', 'max_weight', 'estimated_1rm', 'total_volume', 'total_reps', 'work_sets'])
            .optional()
            .describe('Filter by a single metric; default = all'),
        }),
        response: z.object({ records: z.array(PRRecordSchema) }),
        detail: {
          tags: ['Strength'],
          summary: 'Running-max personal records',
          description:
            'Per exercise + metric, emits a PR every time the running max is beaten. The very first session per ' +
            'metric is skipped (it would always be a PR by definition). Sorted by date descending.',
          security: [{ BearerAuth: [] }],
        },
      },
    )
    .get(
      '/summary/composite/:exerciseId',
      ({ params, query }) => compositeSeries(deps, query, params.exerciseId),
      {
        params: z.object({ exerciseId: z.string() }),
        query: WindowQuerySchema,
        response: z.object({ points: z.array(CompositePointSchema) }),
        detail: {
          tags: ['Strength'],
          summary: 'Z-scored composite signals for a single exercise',
          description:
            'Velocity / tonnage-growth / INOL z-scored against a 90-day baseline (SD floors 0.05 / 0.02 / 0.1) ' +
            'plus a 7-entry trailing ZMA per component. One point per DATE: if a lift was trained ' +
            'twice in a day, the higher-e1RM session represents it (tonnage still sums both).',
          security: [{ BearerAuth: [] }],
        },
      },
    )
    .get(
      '/summary/relative-progression',
      ({ query }) => relativeProgression(deps, selection(query)),
      {
        query: ExercisesQuerySchema,
        response: z.object({
          points: z.array(
            z.object({
              date: z.string(),
              pct: z.record(z.string(), z.number().nullable()),
            }),
          ),
        }),
        detail: {
          tags: ['Strength'],
          summary: 'Relative progression % from first e1RM baseline',
          description:
            'Per exercise: percent change of best-of-day e1RM from the first available e1RM in window.',
          security: [{ BearerAuth: [] }],
        },
      },
    )
    .get('/summary/sparklines', ({ query }) => sparklines(deps, selection(query)), {
      query: ExercisesQuerySchema,
      response: z.object({ byExercise: z.array(SparklineRowSchema) }),
      detail: {
        tags: ['Strength'],
        summary: 'Compact sparkline arrays per exercise',
        description:
          'Last 20 e1RM, last 10 weekly volume totals, last 15 INOL values. ' +
          '`vel` = latest %/day velocity. `dir` = strength direction.',
        security: [{ BearerAuth: [] }],
      },
    })
    .get('/summary/readiness', ({ query }) => readinessSeries(deps, query), {
      query: WindowQuerySchema,
      response: z.object({ points: z.array(ReadinessPointSchema) }),
      detail: {
        tags: ['Strength'],
        summary: 'Per-day strength readiness from Garmin recovery + fatigue debt',
        description:
          'Garmin recovery score (HRV/Sleep/RHR) penalised by recent strength-session INOL within 48h. ' +
          'Returns empty points when fewer than 7 daily-metric rows in the window.',
        security: [{ BearerAuth: [] }],
      },
    })
    .get(
      '/summary/alignment',
      ({ query }) => alignmentMatrix(deps, parseExercises(query.exercises)),
      {
        query: ExercisesOnlyQuerySchema,
        response: z.object({
          grid: z.array(z.array(AlignmentCellSchema)),
        }),
        detail: {
          tags: ['Strength'],
          summary: '3×3 training-recovery alignment matrix',
          description:
            'Buckets each session of the active exercises by (recovery score row, ACWR column) using a 90-day ' +
            'lookback dataset. Returns a 3×3 grid (high/normal/low × under/optimal/caution).',
          security: [{ BearerAuth: [] }],
        },
      },
    )
    .get(
      '/summary/deload-signal',
      ({ query }) => deloadVerdict(deps, parseExercises(query.exercises)),
      {
        query: ExercisesOnlyQuerySchema,
        response: z.object({
          verdict: DeloadVerdictEnum,
          activeSignals: z.array(z.string()),
          physioAvailable: z.boolean(),
        }),
        detail: {
          tags: ['Strength'],
          summary: 'Deload signal verdict + active signal list',
          description:
            'Combines stall, overload, fatigue, and physio signals over the trailing 90 days. >=2 active → deload, ' +
            '=1 → monitor, =0 → progress.',
          security: [{ BearerAuth: [] }],
        },
      },
    )
}
