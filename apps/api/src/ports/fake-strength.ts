import type { DailyMetricRow } from '../lib/strength-formulas.js'
import { makeBodyweightResolver, type WeightEntry } from '../lib/formulas.js'
import type {
  DraftRow,
  ExerciseRow,
  NewSet,
  SetRecord,
  StrengthPorts,
  WorkoutListRow,
  WorkoutRecord,
} from './strength.js'

export type SeedWorkout = {
  date: string
  exercise_id: string
  notes?: string | null
  sets: Array<{ set_type: string; weight_kg: number; reps: number }>
}

export type StrengthSeed = {
  exercises?: ExerciseRow[]
  workouts?: SeedWorkout[]
  weighIns?: WeightEntry[]
  goalWeightKg?: number
  gender?: 'male' | 'female'
  dailyMetrics?: DailyMetricRow[]
}

/** The four lifts the production migration seeds. */
export const SEED_EXERCISES: ExerciseRow[] = [
  {
    id: 'bench_press',
    name: 'Bench Press',
    category: 'push',
    muscle_group: 'chest',
    is_bodyweight: 0,
    display_order: 1,
  },
  {
    id: 'squat',
    name: 'Squat',
    category: 'legs',
    muscle_group: 'quads',
    is_bodyweight: 0,
    display_order: 2,
  },
  {
    id: 'deadlift',
    name: 'Deadlift',
    category: 'hinge',
    muscle_group: 'posterior',
    is_bodyweight: 0,
    display_order: 3,
  },
  {
    id: 'pull_ups',
    name: 'Pull-ups',
    category: 'pull',
    muscle_group: 'back',
    is_bodyweight: 1,
    display_order: 4,
  },
]

const HARD_FALLBACK_BW = 80

/**
 * The strength group's ports in memory. Reads see what the seed and earlier writes put there; the stores
 * answer like their Postgres adapters (same ordering, same filters). `calls` records the writes.
 */
export function fakeStrength(seed: StrengthSeed = {}): StrengthPorts & {
  calls: { created: number; deleted: number; drafted: number }
} {
  const catalog = seed.exercises ?? SEED_EXERCISES
  let nextWorkoutId = 1
  let nextSetId = 1
  const sessions: Array<Omit<WorkoutRecord, 'exercise_name'> & { created_at: string }> = []
  const calls = { created: 0, deleted: 0, drafted: 0 }

  const toSets = (workoutId: number, sets: NewSet[] | SeedWorkout['sets']): SetRecord[] =>
    sets.map((s, i) => ({
      id: nextSetId++,
      workout_id: workoutId,
      set_number: 'set_number' in s ? s.set_number : i + 1,
      set_type: s.set_type,
      weight_kg: s.weight_kg,
      reps: s.reps,
      created_at: null,
    }))

  const add = (w: {
    date: string
    exercise_id: string
    notes: string | null
    sets: NewSet[] | SeedWorkout['sets']
  }) => {
    const id = nextWorkoutId++
    sessions.push({
      id,
      date: w.date,
      exercise_id: w.exercise_id,
      notes: w.notes,
      sets: toSets(id, w.sets),
      created_at: '2026-01-01T00:00:00.000Z',
    })
    return id
  }
  for (const w of seed.workouts ?? []) add({ ...w, notes: w.notes ?? null })

  const nameOf = (exerciseId: string) => catalog.find((e) => e.id === exerciseId)?.name ?? null
  const withName = (w: (typeof sessions)[number]): WorkoutRecord => ({
    id: w.id,
    date: w.date,
    exercise_id: w.exercise_id,
    exercise_name: nameOf(w.exercise_id),
    notes: w.notes,
    sets: w.sets,
  })
  const by = <T>(rows: T[], key: (row: T) => string | number, order: 'asc' | 'desc') =>
    rows.toSorted((a, b) => {
      const [x, y] = [key(a), key(b)]
      const cmp = x < y ? -1 : x > y ? 1 : 0
      return order === 'asc' ? cmp : -cmp
    })

  let gym: { state: unknown; updated_at: string } | undefined
  let drafts: DraftRow | undefined

  return {
    calls,
    exercises: {
      async page({ page, limit, sort, order }) {
        const key = (e: ExerciseRow) =>
          sort === 'name' ? e.name : sort === 'category' ? e.category : (e.display_order ?? 0)
        const rows = by(catalog, key, order).slice((page - 1) * limit, page * limit)
        return { rows, total: catalog.length }
      },
      has: async (id) => catalog.some((e) => e.id === id),
    },

    workouts: {
      async inRange(from, to) {
        return by(
          sessions.filter((w) => w.date >= from && w.date <= to),
          (w) => w.date,
          'asc',
        ).map(withName)
      },
      async page({ page, limit, sort, order, exercise, dateFrom, dateTo }) {
        const matching = sessions.filter(
          (w) =>
            (!exercise || w.exercise_id === exercise) &&
            (!dateFrom || w.date >= dateFrom) &&
            (!dateTo || w.date <= dateTo),
        )
        const rows: WorkoutListRow[] = by(matching, (w) => w[sort], order)
          .slice((page - 1) * limit, page * limit)
          .map((w) => ({
            ...withName(w),
            is_bodyweight: catalog.find((e) => e.id === w.exercise_id)?.is_bodyweight ?? null,
            created_at: w.created_at,
          }))
        return { rows, total: matching.length }
      },
      async upTo(exerciseId, date) {
        return sessions
          .filter((w) => w.exercise_id === exerciseId && w.date <= date)
          .map((w) => ({ ...withName(w), exercise_name: null }))
      },
      exists: async (id) => sessions.some((w) => w.id === id),
      async create(input) {
        calls.created += 1
        return add(input)
      },
      async update(id, patch) {
        const w = sessions.find((s) => s.id === id)
        if (!w) return
        if (patch.date !== undefined) w.date = patch.date
        if (patch.exercise_id !== undefined) w.exercise_id = patch.exercise_id
        if (patch.notes !== undefined) w.notes = patch.notes
        if (patch.sets !== undefined) w.sets = toSets(id, patch.sets)
      },
      async remove(id) {
        calls.deleted += 1
        const at = sessions.findIndex((s) => s.id === id)
        if (at >= 0) sessions.splice(at, 1)
      },
    },

    body: {
      bodyweightAt: async () =>
        makeBodyweightResolver(seed.weighIns ?? [], seed.goalWeightKg ?? HARD_FALLBACK_BW),
      gender: async () => seed.gender ?? 'male',
      dailyMetrics: async ({ from, to }) =>
        by(
          (seed.dailyMetrics ?? []).filter(
            (d) => d.date >= from && (to === undefined || d.date <= to),
          ),
          (d) => d.date,
          'asc',
        ),
    },

    gym: {
      read: async () => gym,
      async replace(state, now) {
        gym = { state, updated_at: now }
        return now
      },
    },

    drafts: {
      read: async () => drafts,
      async save(exerciseId, draft, now) {
        calls.drafted += 1
        const prior =
          (drafts?.state as { drafts?: Record<string, unknown> } | undefined)?.drafts ?? {}
        drafts = { state: { drafts: { ...prior, [exerciseId]: draft } }, updated_at: now }
        return drafts
      },
      async clear(exerciseId, now) {
        if (!drafts) return undefined
        const { [exerciseId]: _removed, ...rest } =
          (drafts.state as { drafts?: Record<string, unknown> }).drafts ?? {}
        drafts = { state: { drafts: rest }, updated_at: now }
        return drafts
      },
    },
  }
}
