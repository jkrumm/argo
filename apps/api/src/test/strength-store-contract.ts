import { describe, expect, it } from 'bun:test'
import type { StrengthSeed } from '../ports/fake-strength.js'
import type { StrengthPorts } from '../ports/strength.js'

type Setup = (seed: StrengthSeed) => Promise<StrengthPorts>

const BENCH_90 = {
  date: '2026-01-10',
  exercise_id: 'bench_press',
  sets: [{ set_type: 'work', weight_kg: 90, reps: 5 }],
}
const BENCH_100 = {
  date: '2026-01-20',
  exercise_id: 'bench_press',
  notes: 'felt good',
  sets: [
    { set_type: 'work', weight_kg: 100, reps: 5 },
    { set_type: 'warmup', weight_kg: 60, reps: 10 },
  ],
}
const PULL_UPS = {
  date: '2026-01-20',
  exercise_id: 'pull_ups',
  sets: [{ set_type: 'work', weight_kg: 10, reps: 5 }],
}
const daily = (date: string) => ({
  date,
  hrv_last_night_avg: 60,
  sleep_score: 80,
  resting_hr: 50,
  steps: 8000,
  moderate_intensity_min: 10,
  vigorous_intensity_min: 5,
  vo2_max: 50,
})

const weights = (sets: Array<{ weight_kg: number }>) =>
  sets.map((s) => s.weight_kg).toSorted((a, b) => a - b)

/**
 * What a strength store promises. It runs over the in-memory fake (unit tier) and over the Postgres adapters
 * (server tier), so the fake that the route tests rely on answers like the real thing. `setup` empties the
 * stores, loads the seed and returns them; the catalog is the four lifts the migration seeds.
 */
export function strengthStoreContract(name: string, setup: Setup) {
  describe(`${name}: workouts`, () => {
    it('inRange: both ends inclusive, oldest first, with sets and the exercise name', async () => {
      const { workouts } = await setup({
        workouts: [BENCH_100, BENCH_90, { ...PULL_UPS, date: '2026-02-01' }],
      })
      const rows = await workouts.inRange('2026-01-10', '2026-01-20')
      expect(rows.map((r) => [r.date, r.exercise_name, r.notes])).toEqual([
        ['2026-01-10', 'Bench Press', null],
        ['2026-01-20', 'Bench Press', 'felt good'],
      ])
      expect(rows[1]!.sets).toHaveLength(2)
      expect(weights(rows[1]!.sets)).toEqual([60, 100])
    })

    it('page: filters, sorts, pages, and counts every match', async () => {
      const { workouts } = await setup({ workouts: [BENCH_90, BENCH_100, PULL_UPS] })
      const base = { page: 1, limit: 10, sort: 'date', order: 'desc' } as const
      const all = await workouts.page(base)
      expect(all.total).toBe(3)
      expect(all.rows[0]!.date).toBe('2026-01-20')

      const bench = await workouts.page({
        ...base,
        exercise: 'bench_press',
        order: 'asc',
        limit: 1,
        page: 2,
      })
      expect(bench.total).toBe(2)
      expect(bench.rows.map((r) => r.date)).toEqual(['2026-01-20'])
      expect(bench.rows[0]!.sets).toHaveLength(2)

      const pullUps = await workouts.page({ ...base, dateFrom: '2026-01-15', exercise: 'pull_ups' })
      expect(pullUps.rows.map((r) => [r.exercise_id, r.is_bodyweight])).toEqual([['pull_ups', 1]])
    })

    it('upTo: the exercise only, on or before the date', async () => {
      const { workouts } = await setup({ workouts: [BENCH_90, BENCH_100, PULL_UPS] })
      const rows = await workouts.upTo('bench_press', '2026-01-10')
      expect(rows.map((r) => r.date)).toEqual(['2026-01-10'])
      expect(rows[0]!.sets).toHaveLength(1)
    })

    it('create, update, remove: the session and its sets move together', async () => {
      const { workouts } = await setup({})
      const id = await workouts.create({
        date: '2026-01-31',
        exercise_id: 'squat',
        notes: null,
        sets: [
          { set_number: 1, set_type: 'work', weight_kg: 140, reps: 3 },
          { set_number: 2, set_type: 'work', weight_kg: 140, reps: 3 },
        ],
      })
      expect(await workouts.exists(id)).toBe(true)
      expect(await workouts.exists(id + 1000)).toBe(false)

      await workouts.update(id, {
        notes: 'heavy',
        sets: [{ set_number: 1, set_type: 'amrap', weight_kg: 120, reps: 8 }],
      })
      const [updated] = await workouts.inRange('2026-01-31', '2026-01-31')
      expect(updated!.notes).toBe('heavy')
      expect(updated!.date).toBe('2026-01-31')
      expect(updated!.sets.map((s) => [s.set_type, s.weight_kg, s.reps])).toEqual([
        ['amrap', 120, 8],
      ])

      await workouts.update(id, { notes: null, date: '2026-01-30' })
      const [moved] = await workouts.inRange('2026-01-30', '2026-01-30')
      expect(moved!.notes).toBeNull()
      expect(moved!.sets).toHaveLength(1)

      await workouts.remove(id)
      expect(await workouts.exists(id)).toBe(false)
      expect(await workouts.inRange('2026-01-01', '2026-12-31')).toEqual([])
    })
  })

  describe(`${name}: exercises`, () => {
    it('page: sorts and pages the catalog, with the total of all of it', async () => {
      const { exercises } = await setup({})
      const page = await exercises.page({ page: 2, limit: 3, sort: 'name', order: 'desc' })
      // Squat, Pull-ups, Deadlift | Bench Press
      expect(page.rows.map((e) => e.id)).toEqual(['bench_press'])
      expect(page.total).toBe(4)
      const curated = await exercises.page({
        page: 1,
        limit: 2,
        sort: 'display_order',
        order: 'asc',
      })
      expect(curated.rows.map((e) => e.id)).toEqual(['bench_press', 'squat'])
    })

    it('has: knows the catalog and nothing else', async () => {
      const { exercises } = await setup({})
      expect(await exercises.has('deadlift')).toBe(true)
      expect(await exercises.has('curl')).toBe(false)
    })
  })

  describe(`${name}: body`, () => {
    it('bodyweightAt: the latest weigh-in on or before the day, else the earliest', async () => {
      const { body } = await setup({
        weighIns: [
          { date: '2026-01-05', weight_kg: 82 },
          { date: '2026-01-15', weight_kg: 84 },
        ],
        goalWeightKg: 75,
      })
      const at = await body.bodyweightAt()
      expect([
        at('2026-01-01'),
        at('2026-01-05'),
        at('2026-01-14'),
        at('2026-01-15'),
        at('2026-03-01'),
      ]).toEqual([82, 82, 82, 84, 84])
    })

    it('bodyweightAt: the goal weight without weigh-ins, 80 kg without a profile', async () => {
      const goal = await (await setup({ goalWeightKg: 75 })).body.bodyweightAt()
      expect(goal('2026-01-01')).toBe(75)
      const none = await (await setup({})).body.bodyweightAt()
      expect(none('2026-01-01')).toBe(80)
    })

    it('gender: female only when the profile says so', async () => {
      expect(await (await setup({ gender: 'female' })).body.gender()).toBe('female')
      expect(await (await setup({})).body.gender()).toBe('male')
    })

    it('dailyMetrics: oldest first, from inclusive, to inclusive when given', async () => {
      const { body } = await setup({
        dailyMetrics: ['2026-01-03', '2026-01-01', '2026-01-02'].map(daily),
      })
      expect((await body.dailyMetrics({ from: '2026-01-02' })).map((d) => d.date)).toEqual([
        '2026-01-02',
        '2026-01-03',
      ])
      expect(
        (await body.dailyMetrics({ from: '2026-01-01', to: '2026-01-02' })).map((d) => d.date),
      ).toEqual(['2026-01-01', '2026-01-02'])
    })
  })

  describe(`${name}: gym`, () => {
    it('read is empty until the first replace, and a replace swaps the whole state', async () => {
      const { gym } = await setup({})
      expect(await gym.read()).toBeUndefined()
      // Postgres hands the timestamp back in its own text form; the instant is what the contract fixes.
      const instant = (stamp: string | null) => new Date(stamp!).toISOString()
      expect(instant(await gym.replace({ activeId: 'a' }, '2026-01-01T00:00:00.000Z'))).toBe(
        '2026-01-01T00:00:00.000Z',
      )
      expect(instant(await gym.replace({ activeId: 'b' }, '2026-01-02T00:00:00.000Z'))).toBe(
        '2026-01-02T00:00:00.000Z',
      )
      const row = await gym.read()
      expect(row!.state).toEqual({ activeId: 'b' })
      expect(new Date(row!.updated_at!).toISOString()).toBe('2026-01-02T00:00:00.000Z')
    })
  })

  describe(`${name}: drafts`, () => {
    const draft = (weight: number) => ({
      date: '2026-01-31',
      sets: [],
      completedCount: weight,
      updated_at: 'x',
    })

    it('save writes one key and leaves the others; clear removes one key', async () => {
      const { drafts } = await setup({})
      expect(await drafts.read()).toBeUndefined()
      expect(await drafts.clear('bench_press', '2026-01-31T10:00:00.000Z')).toBeUndefined()

      await drafts.save('bench_press', draft(1), '2026-01-31T10:00:00.000Z')
      const saved = await drafts.save('squat', draft(2), '2026-01-31T11:00:00.000Z')
      expect(Object.keys((saved.state as { drafts: object }).drafts).toSorted()).toEqual([
        'bench_press',
        'squat',
      ])

      await drafts.save('squat', draft(3), '2026-01-31T12:00:00.000Z')
      const cleared = await drafts.clear('bench_press', '2026-01-31T13:00:00.000Z')
      expect(
        (cleared!.state as { drafts: Record<string, { completedCount: number }> }).drafts,
      ).toEqual({
        squat: draft(3),
      })
      expect(new Date(cleared!.updated_at!).toISOString()).toBe('2026-01-31T13:00:00.000Z')
    })
  })
}
