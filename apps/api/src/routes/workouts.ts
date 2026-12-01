import { Elysia } from 'elysia'
import { z } from 'zod'
import {
  createWorkout,
  deleteWorkout,
  listWorkouts,
  strengthSeries,
  strengthSummary,
  updateWorkout,
} from '../app/strength/workouts.js'
import { WindowQuerySchema } from '../lib/window.js'
import type { AppDeps } from '../ports/deps.js'
import { SetTypeSchema, WorkoutSetSchema } from './schemas.js'

const AchievementSchema = z.object({
  type: z.enum([
    'first_workout',
    'weight_milestone',
    'max_weight_pr',
    'estimated_1rm_pr',
    'volume_pr',
  ]),
  title: z.string(),
  description: z.string(),
  confetti: z.boolean(),
})

const WorkoutWithSetsSchema = z.object({
  id: z.number(),
  date: z.string(),
  exercise_id: z.string(),
  exercise_name: z.string().nullable(),
  is_bodyweight: z.number().nullable(),
  notes: z.string().nullable(),
  created_at: z.string().nullable(),
  sets: z.array(WorkoutSetSchema),
  estimated_1rm_epley: z.number().nullable(),
  estimated_1rm_brzycki: z.number().nullable(),
  estimated_1rm: z.number().nullable(),
  total_volume: z.number(),
})

const StrengthSummaryItemSchema = z.object({
  exercise_id: z.string(),
  exercise_name: z.string(),
  currentE1RM: z.number().nullable(),
  bestE1RM: z.number().nullable(),
  prDate: z.string().nullable().describe('YYYY-MM-DD date of best e1RM in window'),
  totalVolumeWindow: z.number().describe('Sum of all set volumes (weight × reps) in window'),
  sessionCountWindow: z.number().int().describe('Number of workout sessions in window'),
})

const SeriesPointSchema = z.object({
  date: z.string().describe('YYYY-MM-DD'),
  e1rm: z.number().nullable().describe('Estimated 1RM (average of Epley and Brzycki)'),
  volume: z.number().describe('Total session volume (weight × reps)'),
  maxWeight: z.number().describe('Heaviest weight lifted (effective weight including bodyweight)'),
})

export function createWorkoutRoutes(
  deps: Pick<AppDeps, 'workouts' | 'exercises' | 'body' | 'clock'>,
) {
  return new Elysia({ prefix: '/workouts' })
    .get('/summary/strength', ({ query }) => strengthSummary(deps, query), {
      query: WindowQuerySchema,
      response: z.object({ byExercise: z.array(StrengthSummaryItemSchema) }),
      detail: {
        tags: ['Strength'],
        summary: 'Strength summary by exercise',
        description:
          'Server-computed aggregates per exercise for the given window. ' +
          '`currentE1RM` = e1RM of the most recent session; `bestE1RM` = highest e1RM in window; ' +
          '`prDate` = date that best e1RM was achieved. ' +
          'e1RM = the best SINGLE work/amrap set, scored as the average of Epley (w × (1 + reps/30)) and Brzycki (w × 36 / (37 - reps)); ties go to the heavier set. ' +
          'Only reps 1–10 are estimated — the two formulas cross at exactly 10 reps and diverge above it, so higher-rep sets yield no e1RM (null) rather than an inflated guess. ' +
          'Volume = Σ(effective_weight × reps) across all sets. ' +
          'Accept `?window=7d|30d|90d|all` (default 30d) or `?from=YYYY-MM-DD&to=YYYY-MM-DD`.',
        security: [{ BearerAuth: [] }],
      },
    })
    .get('/summary/series', ({ query }) => strengthSeries(deps, query), {
      query: WindowQuerySchema,
      response: z.object({
        byExercise: z.array(
          z.object({
            exercise_id: z.string(),
            exercise_name: z.string(),
            points: z.array(SeriesPointSchema),
          }),
        ),
      }),
      detail: {
        tags: ['Strength'],
        summary: 'Strength time series by exercise',
        description:
          'One data point per workout session per exercise for charting e1RM and volume trends. ' +
          '`maxWeight` is the heaviest effective weight lifted in that session (includes bodyweight for pull-ups). ' +
          'Accept `?window=7d|30d|90d|all` (default 30d) or `?from=YYYY-MM-DD&to=YYYY-MM-DD`.',
        security: [{ BearerAuth: [] }],
      },
    })
    .get(
      '',
      async ({ query }) => {
        const { data, total } = await listWorkouts(deps, {
          page: query.page ?? 1,
          limit: query.limit ?? 50,
          sort: query.sort ?? 'date',
          order: query.order ?? 'desc',
          exercise: query.exercise,
          dateFrom: query.dateFrom,
          dateTo: query.dateTo,
        })
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return { data, total } as any
      },
      {
        query: z.object({
          page: z.coerce.number().int().min(1).default(1).optional(),
          limit: z.coerce.number().int().min(1).max(200).default(50).optional(),
          sort: z.enum(['date', 'id', 'exercise_id', 'created_at']).optional(),
          order: z.enum(['asc', 'desc']).default('desc').optional(),
          exercise: z.string().optional(),
          dateFrom: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .optional(),
          dateTo: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .optional(),
        }),
        response: z.object({
          data: z.array(WorkoutWithSetsSchema),
          total: z.number().int(),
        }),
        detail: {
          tags: ['Strength'],
          summary: 'List workouts',
          description:
            'Returns paginated workout sessions with their sets and server-computed Epley/Brzycki 1RM estimates. `page` is 1-indexed, `limit` ≤ 200. Filters: `exercise` (an exercise_id from GET /exercises), `dateFrom`/`dateTo` (YYYY-MM-DD). Sort: date (default), id, exercise_id, created_at. For aggregates use /workouts/summary/*.',
          security: [{ BearerAuth: [] }],
        },
      },
    )
    .post(
      '',
      async ({ body, set }) => {
        const created = await createWorkout(deps, body)
        if (!created.ok) {
          set.status = 400
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          return `Unknown exercise_id: ${created.exerciseId}` as any
        }
        set.status = 201
        return { id: created.id, achievements: created.achievements }
      },
      {
        body: z.object({
          date: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .describe('YYYY-MM-DD'),
          exercise_id: z.string(),
          notes: z.string().optional(),
          sets: z.array(
            z.object({
              set_number: z.number().min(1),
              set_type: SetTypeSchema,
              weight_kg: z.number().min(0),
              reps: z.number().int().min(1),
            }),
          ),
        }),
        response: {
          201: z.object({ id: z.number(), achievements: z.array(AchievementSchema) }),
          400: z.string(),
        },
        detail: {
          tags: ['Strength'],
          summary: 'Create a workout with sets',
          description:
            'Creates a workout session and its sets atomically (single transaction). 400 if exercise_id is unknown. Response includes any achievements detected against prior history: first_workout, weight_milestone (e.g. crossing 100 kg), max_weight_pr, estimated_1rm_pr, volume_pr — each with a `confetti` flag for the UI.',
          security: [{ BearerAuth: [] }],
        },
      },
    )
    .patch(
      '/:id',
      async ({ params, body, set }) => {
        const updated = await updateWorkout(deps, params.id, body)
        if (updated.ok) return { id: updated.id }
        if (updated.error === 'not_found') {
          set.status = 404
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          return 'Not found' as any
        }
        set.status = 400
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return `Unknown exercise_id: ${updated.exerciseId}` as any
      },
      {
        params: z.object({ id: z.coerce.number().int().positive() }),
        body: z.object({
          date: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .optional(),
          exercise_id: z.string().optional(),
          notes: z.string().nullable().optional(),
          sets: z
            .array(
              z.object({
                set_number: z.number().min(1),
                set_type: SetTypeSchema,
                weight_kg: z.number().min(0),
                reps: z.number().int().min(1),
              }),
            )
            .optional(),
        }),
        response: {
          200: z.object({ id: z.number() }),
          400: z.string(),
          404: z.string(),
        },
        detail: {
          tags: ['Strength'],
          summary: 'Update workout fields and replace sets',
          description:
            'Partial update of a workout. Pass only the fields you want to change. If `sets` is provided, the existing sets are deleted and replaced wholesale in a single transaction (not merged). 400 on unknown exercise_id, 404 on missing workout id.',
          security: [{ BearerAuth: [] }],
        },
      },
    )
    .delete(
      '/:id',
      async ({ params, set }) => {
        const deleted = await deleteWorkout(deps, params.id)
        if (deleted.ok) return { id: deleted.id }
        set.status = 404
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return 'Not found' as any
      },
      {
        params: z.object({ id: z.coerce.number().int().positive() }),
        response: {
          200: z.object({ id: z.number() }),
          404: z.string(),
        },
        detail: {
          tags: ['Strength'],
          summary: 'Delete a workout',
          description:
            'Deletes a workout and all of its sets in a single transaction. There is no soft-delete — hard delete only. Returns 404 if no workout with that id exists.',
          security: [{ BearerAuth: [] }],
        },
      },
    )
}
