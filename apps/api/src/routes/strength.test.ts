import { describe, expect, it } from 'bun:test'
import type { StrengthSeed } from '../ports/fake-strength.js'
import { strengthApp } from '../test/strength-app.js'

const SEED: StrengthSeed = {
  workouts: [
    {
      date: '2026-01-10',
      exercise_id: 'bench_press',
      sets: [{ set_type: 'work', weight_kg: 90, reps: 5 }],
    },
    {
      date: '2026-01-20',
      exercise_id: 'bench_press',
      sets: [
        { set_type: 'work', weight_kg: 100, reps: 5 },
        { set_type: 'warmup', weight_kg: 60, reps: 10 },
      ],
    },
  ],
}
const WINDOW = 'from=2026-01-01&to=2026-01-31'
const json = async (res: Response) => (await res.json()) as any // eslint-disable-line @typescript-eslint/no-explicit-any

// Every /workouts/summary/* route of this file answers 401 without the bearer.
const ROUTES = [
  'heroes',
  'series-detailed',
  'weekly-volume',
  'training-load',
  'records',
  'composite/bench_press',
  'relative-progression',
  'sparklines',
  'readiness',
  'alignment',
  'deload-signal',
]

describe('/workouts/summary/* over the fake stores', () => {
  it.each(ROUTES)('%s is behind the guard', async (route) => {
    const { call } = strengthApp(SEED)
    expect((await call(`/workouts/summary/${route}?${WINDOW}`, { token: null })).status).toBe(401)
  })

  it('records: lists each running-max beaten after the first session, newest first', async () => {
    const { call } = strengthApp(SEED)
    const body = await json(await call(`/workouts/summary/records?${WINDOW}`))
    // 2026-01-20 beats 2026-01-10 on: heaviest set 90 -> 100, e1RM 103.1 -> 114.6, volume 450 -> 1100,
    // reps 5 -> 15. Work sets stay at 1, so that metric has no record.
    expect(
      body.records.map((r: { metric: string; value: number; unit: string }) => [
        r.metric,
        r.value,
        r.unit,
      ]),
    ).toEqual([
      ['max_weight', 100, 'kg'],
      ['estimated_1rm', 114.6, 'kg'],
      ['total_volume', 1100, 'kg'],
      ['total_reps', 15, 'reps'],
    ])
  })

  it('records: narrows to one metric', async () => {
    const { call } = strengthApp(SEED)
    const body = await json(await call(`/workouts/summary/records?${WINDOW}&metric=total_reps`))
    expect(body.records).toEqual([
      {
        date: '2026-01-20',
        exercise_id: 'bench_press',
        exercise_name: 'Bench Press',
        metric: 'total_reps',
        value: 15,
        unit: 'reps',
      },
    ])
  })

  it('exercises: takes a comma list and names an exercise with no session after its id', async () => {
    const { call } = strengthApp(SEED)
    const body = await json(
      await call(`/workouts/summary/sparklines?${WINDOW}&exercises=squat,bench_press`),
    )
    expect(
      body.byExercise.map((e: { exercise_id: string; exercise_name: string }) => [
        e.exercise_id,
        e.exercise_name,
      ]),
    ).toEqual([
      ['squat', 'squat'],
      ['bench_press', 'Bench Press'],
    ])
  })

  it('weekly-volume: carries the exercise name and its landmarks', async () => {
    const { call } = strengthApp(SEED)
    const body = await json(
      await call(`/workouts/summary/weekly-volume?${WINDOW}&exercises=bench_press`),
    )
    expect(body.byExercise[0].exercise_name).toBe('Bench Press')
    expect(Object.keys(body.byExercise[0].landmarks).toSorted()).toEqual(['mav', 'mev', 'mrv'])
  })

  it('readiness: is empty with fewer than 7 days of Garmin data', async () => {
    const { call } = strengthApp(SEED)
    expect(await json(await call(`/workouts/summary/readiness?${WINDOW}`))).toEqual({ points: [] })
  })

  it('heroes: reports no readiness without Garmin data', async () => {
    const { call } = strengthApp(SEED)
    const body = await json(await call(`/workouts/summary/heroes?${WINDOW}`))
    expect(body.readiness).toBeNull()
    expect(body.strengthDirection.leaderExercise).toBe('bench_press')
  })

  it('deload-signal: says progress and no physio data when nothing is wrong', async () => {
    const { call } = strengthApp(SEED)
    expect(await json(await call('/workouts/summary/deload-signal'))).toEqual({
      verdict: 'progress',
      activeSignals: [],
      physioAvailable: false,
    })
  })

  it('alignment: is a 3x3 grid', async () => {
    const { call } = strengthApp(SEED)
    const body = await json(await call('/workouts/summary/alignment'))
    expect(body.grid.map((row: unknown[]) => row.length)).toEqual([3, 3, 3])
  })

  it('composite: gives one point per training date of the exercise', async () => {
    const { call } = strengthApp(SEED)
    const body = await json(await call(`/workouts/summary/composite/bench_press?${WINDOW}`))
    expect(body.points.map((p: { date: string }) => p.date)).toEqual(['2026-01-10', '2026-01-20'])
  })

  it('rejects a window that is not a calendar date', async () => {
    const { call } = strengthApp(SEED)
    expect((await call('/workouts/summary/records?from=2026-02-31')).status).toBe(422)
  })
})
