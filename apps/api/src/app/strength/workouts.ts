import type { z } from 'zod'
import { computeMetrics } from '../../lib/formulas.js'
import { detectAchievements, type WorkoutWithSets } from '../../lib/strength-formulas.js'
import { parseDateWindow, type WindowQuerySchema } from '../../lib/window.js'
import type { Clock } from '../../ports/deps.js'
import type { NewSet, StrengthPorts, WorkoutPageQuery, WorkoutPatch } from '../../ports/strength.js'

type Ports = Pick<StrengthPorts, 'workouts' | 'body'>
type WindowQuery = z.infer<typeof WindowQuerySchema>

const round1 = (v: number) => Math.round(v * 10) / 10

/** Sessions of the window grouped by exercise, in the order the exercises first appear. */
async function sessionsByExercise({ workouts, body }: Ports, window: WindowQuery, now: Date) {
  const { from, to } = parseDateWindow(window, now)
  const sessions = await workouts.inRange(from, to)
  if (sessions.length === 0) return []
  const bwAt = await body.bodyweightAt()
  const byExercise = new Map<
    string,
    {
      exercise_id: string
      exercise_name: string
      sessions: Array<{ date: string; sets: (typeof sessions)[number]['sets']; bodyweight: number }>
    }
  >()
  for (const w of sessions) {
    let entry = byExercise.get(w.exercise_id)
    if (!entry) {
      entry = {
        exercise_id: w.exercise_id,
        exercise_name: w.exercise_name ?? w.exercise_id,
        sessions: [],
      }
      byExercise.set(w.exercise_id, entry)
    }
    entry.sessions.push({ date: w.date, sets: w.sets, bodyweight: bwAt(w.date) })
  }
  return [...byExercise.values()]
}

/** Per exercise: current and best e1RM, the date of the best, window volume and session count. */
export async function strengthSummary(ports: Ports & { clock: Clock }, window: WindowQuery) {
  const exercises = await sessionsByExercise(ports, window, ports.clock())
  const byExercise = exercises.map(({ exercise_id, exercise_name, sessions }) => {
    const scored = sessions.map((s) => {
      const metrics = computeMetrics(s.sets, exercise_id, s.bodyweight)
      return { date: s.date, e1rm: metrics.estimated_1rm, volume: metrics.total_volume }
    })
    const currentE1RM = scored.at(-1)?.e1rm ?? null
    let bestE1RM: number | null = null
    let prDate: string | null = null
    let totalVolumeWindow = 0

    for (const s of scored) {
      totalVolumeWindow += s.volume
      if (s.e1rm !== null && (bestE1RM === null || s.e1rm > bestE1RM)) {
        bestE1RM = s.e1rm
        prDate = s.date
      }
    }

    return {
      exercise_id,
      exercise_name,
      currentE1RM: currentE1RM !== null ? round1(currentE1RM) : null,
      bestE1RM: bestE1RM !== null ? round1(bestE1RM) : null,
      prDate,
      totalVolumeWindow: round1(totalVolumeWindow),
      sessionCountWindow: scored.length,
    }
  })
  return { byExercise }
}

/** One point per session per exercise: e1RM, volume and the heaviest effective weight. */
export async function strengthSeries(ports: Ports & { clock: Clock }, window: WindowQuery) {
  const exercises = await sessionsByExercise(ports, window, ports.clock())
  const byExercise = exercises.map(({ exercise_id, exercise_name, sessions }) => ({
    exercise_id,
    exercise_name,
    points: sessions.map((s) => {
      const metrics = computeMetrics(s.sets, exercise_id, s.bodyweight)
      const isPullUps = exercise_id === 'pull_ups'
      const maxWeight = s.sets.reduce(
        (max, set) => Math.max(max, isPullUps ? set.weight_kg + s.bodyweight : set.weight_kg),
        0,
      )
      return {
        date: s.date,
        e1rm: metrics.estimated_1rm,
        volume: metrics.total_volume,
        maxWeight: round1(maxWeight),
      }
    }),
  }))
  return { byExercise }
}

/** A page of sessions with their sets and the server-computed e1RM and volume. */
export async function listWorkouts({ workouts, body }: Ports, query: WorkoutPageQuery) {
  const { rows, total } = await workouts.page(query)
  if (rows.length === 0) return { data: [], total }
  const bwAt = await body.bodyweightAt()
  const data = rows.map((w) => ({ ...w, ...computeMetrics(w.sets, w.exercise_id, bwAt(w.date)) }))
  return { data, total }
}

export type NewWorkout = {
  date: string
  exercise_id: string
  notes?: string | undefined
  sets: NewSet[]
}

export type UnknownExercise = { ok: false; error: 'unknown_exercise'; exerciseId: string }
export type WorkoutNotFound = { ok: false; error: 'not_found' }

/** Logs a session and reports the achievements it earns against the sessions before it. */
export async function createWorkout(
  { workouts, exercises, body }: Ports & Pick<StrengthPorts, 'exercises'>,
  input: NewWorkout,
) {
  if (!(await exercises.has(input.exercise_id))) {
    return { ok: false, error: 'unknown_exercise', exerciseId: input.exercise_id } as const
  }

  // History is read BEFORE the insert: achievements compare against prior sessions only. It is filtered by
  // date so a backfilled workout does not see later sessions as "prior".
  const prior = await workouts.upTo(input.exercise_id, input.date)
  const bwAt = await body.bodyweightAt()
  const history: WorkoutWithSets[] = prior.map((w) => {
    const metrics = computeMetrics(w.sets, w.exercise_id, bwAt(w.date))
    return {
      id: w.id,
      date: w.date,
      exercise_id: w.exercise_id,
      exercise_name: w.exercise_id,
      sets: w.sets,
      estimated_1rm: metrics.estimated_1rm,
      total_volume: metrics.total_volume,
    }
  })
  const achievements = detectAchievements(input.exercise_id, input.sets, history, bwAt(input.date))

  const id = await workouts.create({
    date: input.date,
    exercise_id: input.exercise_id,
    notes: input.notes ?? null,
    sets: input.sets,
  })
  return { ok: true, id, achievements } as const
}

/** Changes the given fields; `patch.sets` replaces the stored sets wholesale. */
export async function updateWorkout(
  { workouts, exercises }: Pick<StrengthPorts, 'workouts' | 'exercises'>,
  id: number,
  patch: WorkoutPatch,
): Promise<{ ok: true; id: number } | WorkoutNotFound | UnknownExercise> {
  if (!(await workouts.exists(id))) return { ok: false, error: 'not_found' }
  if (patch.exercise_id !== undefined && !(await exercises.has(patch.exercise_id))) {
    return { ok: false, error: 'unknown_exercise', exerciseId: patch.exercise_id }
  }
  await workouts.update(id, patch)
  return { ok: true, id }
}

export async function deleteWorkout(
  { workouts }: Pick<StrengthPorts, 'workouts'>,
  id: number,
): Promise<{ ok: true; id: number } | WorkoutNotFound> {
  if (!(await workouts.exists(id))) return { ok: false, error: 'not_found' }
  await workouts.remove(id)
  return { ok: true, id }
}
