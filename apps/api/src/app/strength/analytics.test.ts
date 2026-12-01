import { describe, expect, it } from 'bun:test'
import { fakeStrength } from '../../ports/fake-strength.js'
import { personalRecords, readinessSeries } from './analytics.js'
import { createWorkout, strengthSummary } from './workouts.js'

const clock = () => new Date('2026-01-31T12:00:00.000Z')
const window = { from: '2026-01-01', to: '2026-01-31' }

describe('the strength use cases over a fake store', () => {
  it('strengthSummary: best and current e1RM, the PR date and the volume, by hand', async () => {
    // 90 x 5: Epley 90 x (1 + 5/30) = 105, Brzycki 90 x 36/32 = 101.25, mean 103.125 -> 103.1.
    // 100 x 5: Epley 116.667, Brzycki 112.5, mean 114.583 -> 114.6. Volume 450 + 500 + 600 (60 x 10).
    const ports = fakeStrength({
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
    })
    expect(await strengthSummary({ ...ports, clock }, window)).toEqual({
      byExercise: [
        {
          exercise_id: 'bench_press',
          exercise_name: 'Bench Press',
          currentE1RM: 114.6,
          bestE1RM: 114.6,
          prDate: '2026-01-20',
          totalVolumeWindow: 1550,
          sessionCountWindow: 2,
        },
      ],
    })
  })

  it('strengthSummary: the PR date is the first session that reached the best e1RM', async () => {
    const same = [{ set_type: 'work', weight_kg: 100, reps: 5 }]
    const ports = fakeStrength({
      workouts: [
        { date: '2026-01-10', exercise_id: 'bench_press', sets: same },
        { date: '2026-01-20', exercise_id: 'bench_press', sets: same },
      ],
    })
    const { byExercise } = await strengthSummary({ ...ports, clock }, window)
    expect(byExercise[0]).toMatchObject({
      bestE1RM: 114.6,
      prDate: '2026-01-10',
      sessionCountWindow: 2,
    })
  })

  it('personalRecords: a lighter later session sets no record', async () => {
    const ports = fakeStrength({
      workouts: [
        {
          date: '2026-01-10',
          exercise_id: 'squat',
          sets: [{ set_type: 'work', weight_kg: 140, reps: 3 }],
        },
        {
          date: '2026-01-17',
          exercise_id: 'squat',
          sets: [{ set_type: 'work', weight_kg: 120, reps: 3 }],
        },
      ],
    })
    const { records } = await personalRecords(
      { ...ports, clock },
      { window, exerciseIds: ['squat'], metric: 'max_weight' },
    )
    expect(records).toEqual([])
  })

  it('readinessSeries: returns no points below 7 days of daily metrics', async () => {
    const ports = fakeStrength({
      dailyMetrics: Array.from({ length: 6 }, (_, i) => ({
        date: `2026-01-0${i + 1}`,
        hrv_last_night_avg: 60,
        sleep_score: 80,
        resting_hr: 50,
        steps: 8000,
        moderate_intensity_min: 10,
        vigorous_intensity_min: 5,
        vo2_max: 50,
      })),
    })
    expect(await readinessSeries({ ...ports, clock }, window)).toEqual({ points: [] })
  })

  it('createWorkout: returns a typed error and writes nothing for an unknown exercise', async () => {
    const ports = fakeStrength()
    const result = await createWorkout(ports, {
      date: '2026-01-31',
      exercise_id: 'curl',
      sets: [{ set_number: 1, set_type: 'work', weight_kg: 20, reps: 10 }],
    })
    expect(result).toEqual({ ok: false, error: 'unknown_exercise', exerciseId: 'curl' })
    expect(ports.calls.created).toBe(0)
  })
})
