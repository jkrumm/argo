import type { z } from 'zod'
import { computeMetrics } from '../../lib/formulas.js'
import { daysAgo, localDate } from '../../lib/local-date.js'
import {
  buildAlignmentMatrix,
  buildCompositeSeries,
  buildOneRmSeries,
  buildReadinessSeries,
  buildRelativeProgressionSeries,
  buildSparklineRow,
  buildWeeklyVolumeSeries,
  computeAcwrSeries,
  computeBalanceComposite,
  computeLoadQuality,
  computeStrengthDirectionHero,
  computeStrengthRatios,
  deloadSignal,
  findPRPoints,
  volumeLandmarks,
  type MetricKey,
  type WorkoutWithSets,
} from '../../lib/strength-formulas.js'
import { parseDateWindow, windowEnd, type WindowQuerySchema } from '../../lib/window.js'
import type { Clock } from '../../ports/deps.js'
import type { StrengthPorts } from '../../ports/strength.js'

type WindowQuery = z.infer<typeof WindowQuerySchema>
type Deps = Pick<StrengthPorts, 'workouts' | 'body'> & { clock: Clock }
type Selection = { window: WindowQuery; exerciseIds: string[] }

type LoadedWorkout = WorkoutWithSets & { notes: string | null }
type BodyweightAt = (date: string) => number

const round1 = (v: number) => Math.round(v * 10) / 10

/** Sessions with date in [from, to], oldest first, scored with the body weight of their day. */
async function loadSessions(
  { workouts }: Pick<Deps, 'workouts'>,
  from: string,
  to: string,
  bwAt: BodyweightAt,
): Promise<LoadedWorkout[]> {
  const rows = await workouts.inRange(from, to)
  return rows.map((r) => {
    const metrics = computeMetrics(r.sets, r.exercise_id, bwAt(r.date))
    return {
      id: r.id,
      date: r.date,
      exercise_id: r.exercise_id,
      exercise_name: r.exercise_name ?? r.exercise_id,
      notes: r.notes,
      sets: r.sets,
      estimated_1rm: metrics.estimated_1rm,
      total_volume: metrics.total_volume,
    }
  })
}

function groupByExercise(rows: LoadedWorkout[]): Map<string, LoadedWorkout[]> {
  const m = new Map<string, LoadedWorkout[]>()
  for (const w of rows) {
    const list = m.get(w.exercise_id) ?? []
    list.push(w)
    m.set(w.exercise_id, list)
  }
  return m
}

/** The window of a request and the sessions in it. */
async function loadWindow(deps: Deps, window: WindowQuery) {
  const now = deps.clock()
  const { from, to } = parseDateWindow(window, now)
  const bwAt = await deps.body.bodyweightAt()
  const rows = await loadSessions(deps, from, to, bwAt)
  return { from, to, today: localDate(now), bwAt, rows, byEx: groupByExercise(rows) }
}

/** The last 90 days up to today: what the alignment and the deload signal look at. */
async function loadLookback(deps: Deps) {
  const now = deps.clock()
  const today = localDate(now)
  const from = daysAgo(90, now)
  const bwAt = await deps.body.bodyweightAt()
  const rows = await loadSessions(deps, from, today, bwAt)
  return { from, today, bwAt, rows, byEx: groupByExercise(rows) }
}

export async function strengthHeroes(deps: Deps, { window, exerciseIds }: Selection) {
  const { to, today, bwAt, rows, byEx } = await loadWindow(deps, window)
  const gender = await deps.body.gender()

  const strengthDirection = computeStrengthDirectionHero(byEx, exerciseIds)
  const loadQuality = computeLoadQuality(byEx, exerciseIds, bwAt, windowEnd(to, today))
  const ratios = computeStrengthRatios(byEx, bwAt(today), gender)
  const balance = computeBalanceComposite(ratios)
  const worstPair =
    balance.worstPair && balance.worstPair.ratio !== null
      ? {
          label: balance.worstPair.label,
          ratio: balance.worstPair.ratio,
          range: balance.worstPair.range,
          scaleMax: balance.worstPair.scaleMax,
        }
      : null

  // Readiness: up to 90 days of daily metrics, reported only when there are at least 7 rows.
  const dailyRows = await deps.body.dailyMetrics({ from: daysAgo(90, deps.clock()) })
  let readiness: {
    score: number | null
    verdict: 'Push' | 'Normal' | 'Rest'
    driver: string | null
  } | null = null
  if (dailyRows.length >= 7) {
    const last = buildReadinessSeries(dailyRows, rows, bwAt).at(-1) ?? null
    if (last) {
      const score = last.readiness
      const verdict =
        score === null ? 'Normal' : score >= 70 ? 'Push' : score >= 40 ? 'Normal' : 'Rest'
      readiness = { score, verdict, driver: last.driver }
    }
  }

  return {
    strengthDirection,
    loadQuality,
    balance: { status: balance.status, worstPair, ratios: ratios.pairs },
    readiness,
  }
}

export async function strengthSeriesDetailed(deps: Deps, { window, exerciseIds }: Selection) {
  const { bwAt, byEx } = await loadWindow(deps, window)
  const byExercise = exerciseIds.map((exId) => {
    const list = byEx.get(exId) ?? []
    return {
      exercise_id: exId,
      exercise_name: list[0]?.exercise_name ?? exId,
      points: buildOneRmSeries(list, bwAt),
    }
  })
  return { byExercise }
}

export async function weeklyVolume(deps: Deps, { window, exerciseIds }: Selection) {
  const { bwAt, byEx } = await loadWindow(deps, window)
  const byExercise = exerciseIds.map((exId) => {
    const list = byEx.get(exId) ?? []
    return {
      exercise_id: exId,
      exercise_name: list[0]?.exercise_name ?? exId,
      landmarks: volumeLandmarks(list),
      points: buildWeeklyVolumeSeries(list, bwAt),
    }
  })
  return { byExercise }
}

export async function trainingLoad(deps: Deps, { window, exerciseIds }: Selection) {
  const { to, today, byEx } = await loadWindow(deps, window)
  const byExercise = exerciseIds.map((exId) => {
    const list = byEx.get(exId) ?? []
    return {
      exercise_id: exId,
      exercise_name: list[0]?.exercise_name ?? exId,
      points: computeAcwrSeries(list, windowEnd(to, today)).map((p) => ({
        date: p.date,
        acute: round1(p.acute),
        chronic: round1(p.chronic),
        acwr: p.acwr !== null ? Math.round(p.acwr * 100) / 100 : null,
        zone: p.zone,
      })),
    }
  })
  return { byExercise }
}

const METRIC_UNITS: Record<MetricKey, 'kg' | 'reps' | 'sets' | '%'> = {
  max_weight: 'kg',
  estimated_1rm: 'kg',
  total_volume: 'kg',
  total_reps: 'reps',
  work_sets: 'sets',
  avg_intensity: '%',
}

/** Every time a running max was beaten, newest first. The first session of a metric is never a record. */
export async function personalRecords(
  deps: Deps,
  { window, exerciseIds, metric }: Selection & { metric?: MetricKey | 'all' | undefined },
) {
  const { bwAt, byEx } = await loadWindow(deps, window)
  const metrics: MetricKey[] =
    metric && metric !== 'all'
      ? [metric]
      : ['max_weight', 'estimated_1rm', 'total_volume', 'total_reps', 'work_sets']

  const records: Array<{
    date: string
    exercise_id: string
    exercise_name: string
    metric: MetricKey
    value: number
    unit: 'kg' | 'reps' | 'sets' | '%'
  }> = []
  for (const exId of exerciseIds) {
    const list = (byEx.get(exId) ?? []).toSorted((a, b) => a.date.localeCompare(b.date))
    if (list.length === 0) continue
    const exName = list[0]!.exercise_name
    for (const m of metrics) {
      for (const p of findPRPoints(list, m, bwAt)) {
        records.push({
          date: p.date,
          exercise_id: p.exercise_id,
          exercise_name: exName,
          metric: m,
          value: round1(p.value),
          unit: METRIC_UNITS[m],
        })
      }
    }
  }
  records.sort((a, b) => b.date.localeCompare(a.date))
  return { records }
}

export async function compositeSeries(deps: Deps, window: WindowQuery, exerciseId: string) {
  const { bwAt, rows } = await loadWindow(deps, window)
  const points = buildCompositeSeries(
    rows.filter((w) => w.exercise_id === exerciseId),
    bwAt,
  )
  return { points }
}

export async function relativeProgression(deps: Deps, { window, exerciseIds }: Selection) {
  const { byEx } = await loadWindow(deps, window)
  return { points: buildRelativeProgressionSeries(byEx, exerciseIds) }
}

export async function sparklines(deps: Deps, { window, exerciseIds }: Selection) {
  const { bwAt, byEx } = await loadWindow(deps, window)
  const byExercise = exerciseIds.map((exId) => {
    const list = byEx.get(exId) ?? []
    return {
      exercise_id: exId,
      exercise_name: list[0]?.exercise_name ?? exId,
      ...buildSparklineRow(list, bwAt),
    }
  })
  return { byExercise }
}

/** Garmin recovery per day, reduced by recent strength fatigue; empty with fewer than 7 days of Garmin data. */
export async function readinessSeries(deps: Deps, window: WindowQuery) {
  const { from, to, bwAt, rows } = await loadWindow(deps, window)
  const dailyRows = await deps.body.dailyMetrics({ from, to })
  if (dailyRows.length < 7) return { points: [] }
  return { points: buildReadinessSeries(dailyRows, rows, bwAt) }
}

export async function alignmentMatrix(deps: Deps, exerciseIds: string[]) {
  const { from, today, bwAt, rows, byEx } = await loadLookback(deps)
  const dailyRows = await deps.body.dailyMetrics({ from })
  const readiness = buildReadinessSeries(dailyRows, rows, bwAt)
  return { grid: buildAlignmentMatrix(readiness, byEx, exerciseIds, today) }
}

export async function deloadVerdict(deps: Deps, exerciseIds: string[]) {
  const { from, today, byEx } = await loadLookback(deps)
  const dailyRows = await deps.body.dailyMetrics({ from })
  return deloadSignal(byEx, dailyRows, exerciseIds, today)
}
