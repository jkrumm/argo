import { and, asc, count, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm'
import type { Db } from '../db/index.js'
import {
  dailyMetrics,
  exercises,
  gymState,
  userProfile,
  weightLog,
  workoutDraft,
  workouts,
  workoutSets,
} from '../db/schema.js'
import { makeBodyweightResolver } from '../lib/formulas.js'
import type {
  BodyStore,
  DraftStore,
  ExerciseCatalog,
  GymStore,
  SetRecord,
  StrengthPorts,
  WorkoutStore,
} from '../ports/strength.js'

const HARD_FALLBACK_BW = 80

function exerciseCatalog(db: Db): ExerciseCatalog {
  return {
    async page({ page, limit, sort, order }) {
      const sortCol =
        sort === 'name'
          ? exercises.name
          : sort === 'category'
            ? exercises.category
            : exercises.display_order
      const [rows, countResult] = await Promise.all([
        db
          .select()
          .from(exercises)
          .orderBy(order === 'desc' ? desc(sortCol) : asc(sortCol))
          .limit(limit)
          .offset((page - 1) * limit),
        db.select({ count: count() }).from(exercises),
      ])
      return { rows, total: Number(countResult[0]?.count ?? 0) }
    },
    async has(id) {
      const [row] = await db
        .select({ id: exercises.id })
        .from(exercises)
        .where(eq(exercises.id, id))
      return row !== undefined
    },
  }
}

function groupSets(sets: SetRecord[]): Map<number, SetRecord[]> {
  const byWorkout = new Map<number, SetRecord[]>()
  for (const s of sets) {
    const list = byWorkout.get(s.workout_id) ?? []
    list.push(s)
    byWorkout.set(s.workout_id, list)
  }
  return byWorkout
}

function workoutStore(db: Db): WorkoutStore {
  const setsOf = async (ids: number[]) =>
    ids.length === 0
      ? new Map<number, SetRecord[]>()
      : groupSets(await db.select().from(workoutSets).where(inArray(workoutSets.workout_id, ids)))

  return {
    async inRange(from, to) {
      const rows = await db
        .select({
          id: workouts.id,
          date: workouts.date,
          exercise_id: workouts.exercise_id,
          exercise_name: exercises.name,
          notes: workouts.notes,
        })
        .from(workouts)
        .leftJoin(exercises, eq(workouts.exercise_id, exercises.id))
        .where(and(gte(workouts.date, from), lte(workouts.date, to)))
        .orderBy(asc(workouts.date))
      const sets = await setsOf(rows.map((r) => r.id))
      return rows.map((r) => ({ ...r, sets: sets.get(r.id) ?? [] }))
    },

    async page({ page, limit, sort, order, exercise, dateFrom, dateTo }) {
      const conds = []
      if (exercise) conds.push(eq(workouts.exercise_id, exercise))
      if (dateFrom) conds.push(gte(workouts.date, dateFrom))
      if (dateTo) conds.push(lte(workouts.date, dateTo))
      const where = conds.length > 0 ? and(...conds) : undefined

      const col =
        sort === 'exercise_id'
          ? workouts.exercise_id
          : sort === 'id'
            ? workouts.id
            : sort === 'created_at'
              ? workouts.created_at
              : workouts.date
      const [rows, countResult] = await Promise.all([
        db
          .select({
            id: workouts.id,
            date: workouts.date,
            exercise_id: workouts.exercise_id,
            exercise_name: exercises.name,
            is_bodyweight: exercises.is_bodyweight,
            notes: workouts.notes,
            created_at: workouts.created_at,
          })
          .from(workouts)
          .leftJoin(exercises, eq(workouts.exercise_id, exercises.id))
          .where(where)
          .orderBy(order === 'asc' ? asc(col) : desc(col))
          .limit(limit)
          .offset((page - 1) * limit),
        db.select({ count: count() }).from(workouts).where(where),
      ])
      const sets = await setsOf(rows.map((r) => r.id))
      return {
        rows: rows.map((r) => ({ ...r, sets: sets.get(r.id) ?? [] })),
        total: Number(countResult[0]?.count ?? 0),
      }
    },

    async upTo(exerciseId, date) {
      const rows = await db
        .select({
          id: workouts.id,
          date: workouts.date,
          exercise_id: workouts.exercise_id,
          notes: workouts.notes,
        })
        .from(workouts)
        .where(and(eq(workouts.exercise_id, exerciseId), lte(workouts.date, date)))
      const sets = await setsOf(rows.map((r) => r.id))
      return rows.map((r) => ({ ...r, exercise_name: null, sets: sets.get(r.id) ?? [] }))
    },

    async exists(id) {
      const [row] = await db.select({ id: workouts.id }).from(workouts).where(eq(workouts.id, id))
      return row !== undefined
    },

    create: (input) =>
      db.transaction(async (tx) => {
        const [workout] = await tx
          .insert(workouts)
          .values({ date: input.date, exercise_id: input.exercise_id, notes: input.notes })
          .returning()
        if (input.sets.length > 0) {
          await tx
            .insert(workoutSets)
            .values(input.sets.map((s) => ({ workout_id: workout!.id, ...s })))
        }
        return workout!.id
      }),

    update: (id, patch) =>
      db.transaction(async (tx) => {
        const updateData: Partial<typeof workouts.$inferInsert> = {}
        if (patch.date !== undefined) updateData.date = patch.date
        if (patch.exercise_id !== undefined) updateData.exercise_id = patch.exercise_id
        if (patch.notes !== undefined) updateData.notes = patch.notes

        if (Object.keys(updateData).length > 0) {
          await tx.update(workouts).set(updateData).where(eq(workouts.id, id))
        }

        if (patch.sets !== undefined) {
          await tx.delete(workoutSets).where(eq(workoutSets.workout_id, id))
          if (patch.sets.length > 0) {
            await tx.insert(workoutSets).values(patch.sets.map((s) => ({ workout_id: id, ...s })))
          }
        }
      }),

    remove: (id) =>
      db.transaction(async (tx) => {
        await tx.delete(workoutSets).where(eq(workoutSets.workout_id, id))
        await tx.delete(workouts).where(eq(workouts.id, id))
      }),
  }
}

function bodyStore(db: Db): BodyStore {
  return {
    async bodyweightAt() {
      const entries = await db
        .select({ date: weightLog.date, weight_kg: weightLog.weight_kg })
        .from(weightLog)
        .orderBy(asc(weightLog.date))
      const [profile] = await db
        .select({ goal_weight_kg: userProfile.goal_weight_kg })
        .from(userProfile)
        .where(eq(userProfile.id, 1))
      return makeBodyweightResolver(entries, profile?.goal_weight_kg ?? HARD_FALLBACK_BW)
    },

    async gender() {
      const [profile] = await db
        .select({ gender: userProfile.gender })
        .from(userProfile)
        .where(eq(userProfile.id, 1))
      return profile?.gender === 'female' ? 'female' : 'male'
    },

    dailyMetrics: ({ from, to }) =>
      db
        .select({
          date: dailyMetrics.date,
          hrv_last_night_avg: dailyMetrics.hrv_last_night_avg,
          sleep_score: dailyMetrics.sleep_score,
          resting_hr: dailyMetrics.resting_hr,
          steps: dailyMetrics.steps,
          moderate_intensity_min: dailyMetrics.moderate_intensity_min,
          vigorous_intensity_min: dailyMetrics.vigorous_intensity_min,
          vo2_max: dailyMetrics.vo2_max,
        })
        .from(dailyMetrics)
        .where(
          to === undefined
            ? gte(dailyMetrics.date, from)
            : and(gte(dailyMetrics.date, from), lte(dailyMetrics.date, to)),
        )
        .orderBy(asc(dailyMetrics.date)),
  }
}

function gymStore(db: Db): GymStore {
  return {
    async read() {
      const [row] = await db.select().from(gymState).where(eq(gymState.id, 1))
      return row && { state: row.state, updated_at: row.updated_at }
    },
    async replace(state, now) {
      const [saved] = await db
        .insert(gymState)
        .values({ id: 1, state, updated_at: now })
        .onConflictDoUpdate({ target: gymState.id, set: { state, updated_at: now } })
        .returning()
      return saved?.updated_at ?? null
    },
  }
}

// Normalize-then-write, so the update works from any prior row state — including a `state` that somehow
// lost its `drafts` key, which plain `jsonb_set` would silently no-op on (create_missing only creates the
// LEAF, not its parent).
const normalized = sql`jsonb_build_object('drafts', coalesce(${workoutDraft.state}->'drafts', '{}'::jsonb))`

function draftStore(db: Db): DraftStore {
  return {
    async read() {
      const [row] = await db.select().from(workoutDraft).where(eq(workoutDraft.id, 1))
      return row && { state: row.state, updated_at: row.updated_at }
    },
    async save(exerciseId, draft, now) {
      // A single-path jsonb_set rather than a whole-state replace: the other keys belong to other devices'
      // in-flight drafts, and a read-modify-write would drop any that appeared since our last read.
      const [saved] = await db
        .insert(workoutDraft)
        .values({ id: 1, state: { drafts: { [exerciseId]: draft } }, updated_at: now })
        .onConflictDoUpdate({
          target: workoutDraft.id,
          set: {
            state: sql`jsonb_set(${normalized}, array['drafts', ${exerciseId}], ${JSON.stringify(draft)}::jsonb, true)`,
            updated_at: now,
          },
        })
        .returning()
      return { state: saved?.state, updated_at: saved?.updated_at ?? now }
    },
    async clear(exerciseId, now) {
      const [saved] = await db
        .update(workoutDraft)
        .set({ state: sql`${normalized} #- array['drafts', ${exerciseId}]`, updated_at: now })
        .where(eq(workoutDraft.id, 1))
        .returning()
      return saved && { state: saved.state, updated_at: saved.updated_at }
    },
  }
}

/** The strength group's Postgres adapters over one pool. */
export function createStrengthStores(db: Db): StrengthPorts {
  return {
    exercises: exerciseCatalog(db),
    workouts: workoutStore(db),
    body: bodyStore(db),
    gym: gymStore(db),
    drafts: draftStore(db),
  }
}
