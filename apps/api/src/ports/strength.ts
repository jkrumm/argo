import type { exercises, workoutSets } from '../db/schema.js'
import type { DailyMetricRow } from '../lib/strength-formulas.js'

export type ExerciseRow = typeof exercises.$inferSelect
export type SetRecord = typeof workoutSets.$inferSelect

/** One logged session with its sets. `exercise_name` is null when the exercise is not in the catalog. */
export type WorkoutRecord = {
  id: number
  date: string
  exercise_id: string
  exercise_name: string | null
  notes: string | null
  sets: SetRecord[]
}

export type WorkoutListRow = WorkoutRecord & {
  is_bodyweight: number | null
  created_at: string | null
}

export type WorkoutPageQuery = {
  page: number
  limit: number
  sort: 'date' | 'id' | 'exercise_id' | 'created_at'
  order: 'asc' | 'desc'
  exercise?: string | undefined
  dateFrom?: string | undefined
  dateTo?: string | undefined
}

export type NewSet = { set_number: number; set_type: string; weight_kg: number; reps: number }

export type WorkoutPatch = {
  date?: string | undefined
  exercise_id?: string | undefined
  notes?: string | null | undefined
  /** Given: the stored sets are replaced wholesale. */
  sets?: NewSet[] | undefined
}

/** The exercise reference table. */
export type ExerciseCatalog = {
  page(query: {
    page: number
    limit: number
    sort: 'display_order' | 'name' | 'category'
    order: 'asc' | 'desc'
  }): Promise<{ rows: ExerciseRow[]; total: number }>
  has(id: string): Promise<boolean>
}

/** Workouts and their sets. A session and its sets are always written in one transaction. */
export type WorkoutStore = {
  /** Sessions with date in [from, to] (both inclusive), oldest first, each with its sets. */
  inRange(from: string, to: string): Promise<WorkoutRecord[]>
  /** One page of sessions with their sets, and the number of sessions the filters match. */
  page(query: WorkoutPageQuery): Promise<{ rows: WorkoutListRow[]; total: number }>
  /** Sessions of one exercise dated on or before `date`, with their sets. */
  upTo(exerciseId: string, date: string): Promise<WorkoutRecord[]>
  exists(id: number): Promise<boolean>
  create(input: {
    date: string
    exercise_id: string
    notes: string | null
    sets: NewSet[]
  }): Promise<number>
  update(id: number, patch: WorkoutPatch): Promise<void>
  /** Deletes the session and its sets. */
  remove(id: number): Promise<void>
}

/** What the strength analytics read from the other health tables. */
export type BodyStore = {
  /** The body weight on a date: the latest weigh-in on or before it, else the earliest, else the profile's goal weight. */
  bodyweightAt(): Promise<(date: string) => number>
  gender(): Promise<'male' | 'female'>
  /** Garmin daily metrics with date in [from, to]; no `to` means open-ended. Oldest first. */
  dailyMetrics(range: { from: string; to?: string }): Promise<DailyMetricRow[]>
}

/** The single gym-equipment row. `state` is the stored jsonb, not yet checked against the schema. */
export type GymStore = {
  read(): Promise<{ state: unknown; updated_at: string | null } | undefined>
  /** Writes (inserts or replaces) the whole state and returns the stored `updated_at`. */
  replace(state: unknown, now: string): Promise<string | null>
}

export type DraftRow = { state: unknown; updated_at: string | null }

/** The single workout-draft row: a jsonb map keyed by exercise id, written one key at a time. */
export type DraftStore = {
  read(): Promise<DraftRow | undefined>
  /** Sets the draft of one exercise and leaves the other keys alone. */
  save(exerciseId: string, draft: unknown, now: string): Promise<DraftRow>
  /** Removes one key; undefined when no row exists. */
  clear(exerciseId: string, now: string): Promise<DraftRow | undefined>
}

export type StrengthPorts = {
  exercises: ExerciseCatalog
  workouts: WorkoutStore
  body: BodyStore
  gym: GymStore
  drafts: DraftStore
}
