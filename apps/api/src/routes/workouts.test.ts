import { describe, expect, it } from 'bun:test'
import type { StrengthSeed } from '../ports/fake-strength.js'
import { strengthApp } from '../test/strength-app.js'

const SEED: StrengthSeed = {
  weighIns: [{ date: '2026-01-05', weight_kg: 82 }],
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
    // Pull-ups add the body weight (82 kg from 2026-01-05): 10 + 82 = 92 kg.
    {
      date: '2026-01-10',
      exercise_id: 'pull_ups',
      sets: [{ set_type: 'work', weight_kg: 10, reps: 5 }],
    },
  ],
}
const WINDOW = 'from=2026-01-01&to=2026-01-31'
const json = async (res: Response) => (await res.json()) as any // eslint-disable-line @typescript-eslint/no-explicit-any

const SET = { set_number: 1, set_type: 'work', weight_kg: 100, reps: 5 }

describe('GET /workouts/summary/strength', () => {
  it('is behind the guard', async () => {
    expect(
      (await strengthApp(SEED).call(`/workouts/summary/strength?${WINDOW}`, { token: null }))
        .status,
    ).toBe(401)
  })

  it('answers an empty list when the window holds no session', async () => {
    const { call } = strengthApp(SEED)
    expect(
      await json(await call('/workouts/summary/strength?from=2025-01-01&to=2025-01-31')),
    ).toEqual({
      byExercise: [],
    })
  })

  it('scores each exercise: e1RM of the best set, volume of every set, pull-ups plus the body weight', async () => {
    const { call } = strengthApp(SEED)
    const body = await json(await call(`/workouts/summary/strength?${WINDOW}`))
    expect(body.byExercise).toEqual([
      // 100 x 5: Epley 116.7, Brzycki 112.5, mean 114.6. Volume 90x5 + 100x5 + 60x10 = 1550.
      {
        exercise_id: 'bench_press',
        exercise_name: 'Bench Press',
        currentE1RM: 114.6,
        bestE1RM: 114.6,
        prDate: '2026-01-20',
        totalVolumeWindow: 1550,
        sessionCountWindow: 2,
      },
      // 92 x 5: Epley 107.3, Brzycki 103.5, mean 105.4. Volume 92 x 5 = 460.
      {
        exercise_id: 'pull_ups',
        exercise_name: 'Pull-ups',
        currentE1RM: 105.4,
        bestE1RM: 105.4,
        prDate: '2026-01-10',
        totalVolumeWindow: 460,
        sessionCountWindow: 1,
      },
    ])
  })
})

describe('GET /workouts/summary/series', () => {
  it('gives one point per session with the heaviest effective weight', async () => {
    const { call } = strengthApp(SEED)
    const body = await json(await call(`/workouts/summary/series?${WINDOW}`))
    expect(body.byExercise).toEqual([
      {
        exercise_id: 'bench_press',
        exercise_name: 'Bench Press',
        points: [
          { date: '2026-01-10', e1rm: 103.1, volume: 450, maxWeight: 90 },
          { date: '2026-01-20', e1rm: 114.6, volume: 1100, maxWeight: 100 },
        ],
      },
      {
        exercise_id: 'pull_ups',
        exercise_name: 'Pull-ups',
        points: [{ date: '2026-01-10', e1rm: 105.4, volume: 460, maxWeight: 92 }],
      },
    ])
  })
})

describe('GET /workouts', () => {
  it('pages newest first with the sets and the computed estimates', async () => {
    const { call } = strengthApp(SEED)
    const body = await json(await call('/workouts?exercise=bench_press&limit=1'))
    expect(body.total).toBe(2)
    expect(body.data).toHaveLength(1)
    expect(body.data[0]).toMatchObject({
      date: '2026-01-20',
      exercise_id: 'bench_press',
      exercise_name: 'Bench Press',
      is_bodyweight: 0,
      estimated_1rm_epley: 116.7,
      estimated_1rm_brzycki: 112.5,
      estimated_1rm: 114.6,
      total_volume: 1100,
    })
    expect(body.data[0].sets).toHaveLength(2)
  })

  it('filters by date and sorts ascending on request', async () => {
    const { call } = strengthApp(SEED)
    const body = await json(
      await call('/workouts?dateFrom=2026-01-10&dateTo=2026-01-10&sort=exercise_id&order=asc'),
    )
    expect(body.data.map((w: { exercise_id: string }) => w.exercise_id)).toEqual([
      'bench_press',
      'pull_ups',
    ])
    expect(body.total).toBe(2)
  })
})

describe('POST /workouts', () => {
  it('logs the session and celebrates the first one of an exercise', async () => {
    const { call, strength } = strengthApp()
    const res = await call('/workouts', {
      method: 'POST',
      body: { date: '2026-01-31', exercise_id: 'bench_press', sets: [SET] },
    })
    expect(res.status).toBe(201)
    const body = await json(res)
    expect(body.id).toBe(1)
    expect(body.achievements.map((a: { type: string }) => a.type)).toEqual(['first_workout'])
    expect(strength.calls.created).toBe(1)
  })

  it('reports a weight milestone and a max-weight PR against the earlier sessions only', async () => {
    const { call } = strengthApp(SEED)
    const res = await call('/workouts', {
      method: 'POST',
      body: { date: '2026-01-31', exercise_id: 'bench_press', sets: [{ ...SET, weight_kg: 110 }] },
    })
    const types = (await json(res)).achievements.map((a: { type: string }) => a.type)
    expect(types).toContain('weight_milestone')
    expect(types).toContain('max_weight_pr')
  })

  it('answers 400 with the id and writes nothing for an unknown exercise', async () => {
    const { call, strength } = strengthApp()
    const res = await call('/workouts', {
      method: 'POST',
      body: { date: '2026-01-31', exercise_id: 'curl', sets: [SET] },
    })
    expect(res.status).toBe(400)
    expect(await res.text()).toBe('Unknown exercise_id: curl')
    expect(strength.calls.created).toBe(0)
  })
})

describe('PATCH /workouts/:id', () => {
  it('replaces the sets wholesale and leaves the other fields', async () => {
    const { call } = strengthApp(SEED)
    const res = await call('/workouts/1', {
      method: 'PATCH',
      body: { sets: [{ ...SET, weight_kg: 95 }] },
    })
    expect(res.status).toBe(200)
    expect(await json(res)).toEqual({ id: 1 })
    const listed = await json(
      await call('/workouts?dateFrom=2026-01-10&dateTo=2026-01-10&exercise=bench_press'),
    )
    expect(listed.data[0].sets.map((s: { weight_kg: number }) => s.weight_kg)).toEqual([95])
    expect(listed.data[0].date).toBe('2026-01-10')
  })

  it('answers 404 for a missing workout and 400 for an unknown exercise', async () => {
    const { call } = strengthApp(SEED)
    const missing = await call('/workouts/99', { method: 'PATCH', body: { notes: 'x' } })
    expect(missing.status).toBe(404)
    expect(await missing.text()).toBe('Not found')
    const unknown = await call('/workouts/1', { method: 'PATCH', body: { exercise_id: 'curl' } })
    expect(unknown.status).toBe(400)
    expect(await unknown.text()).toBe('Unknown exercise_id: curl')
  })
})

describe('DELETE /workouts/:id', () => {
  it('deletes the session, and answers 404 the second time', async () => {
    const { call, strength } = strengthApp(SEED)
    const first = await call('/workouts/1', { method: 'DELETE' })
    expect(first.status).toBe(200)
    expect(await json(first)).toEqual({ id: 1 })
    expect(strength.calls.deleted).toBe(1)
    expect((await call('/workouts/1', { method: 'DELETE' })).status).toBe(404)
    expect((await json(await call('/workouts'))).total).toBe(2)
  })
})
