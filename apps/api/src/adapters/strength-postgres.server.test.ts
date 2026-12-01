import { beforeAll, describe, expect, it } from 'bun:test'
import { sql } from 'drizzle-orm'
import { db, runMigrations } from '../db/index.js'
import {
  dailyMetrics,
  gymState,
  userProfile,
  weightLog,
  workoutDraft,
  workouts,
  workoutSets,
} from '../db/schema.js'
import type { StrengthSeed } from '../ports/fake-strength.js'
import { strengthStoreContract } from '../test/strength-store-contract.js'
import { createStrengthStores } from './strength-postgres.js'

beforeAll(async () => {
  await runMigrations()
})

async function empty() {
  await db.delete(workoutSets)
  await db.delete(workouts)
  await db.delete(weightLog)
  await db.delete(dailyMetrics)
  await db.delete(userProfile)
  await db.delete(gymState)
  await db.delete(workoutDraft)
}

async function load(seed: StrengthSeed) {
  await empty()
  const stores = createStrengthStores(db)
  for (const w of seed.workouts ?? []) {
    await stores.workouts.create({
      date: w.date,
      exercise_id: w.exercise_id,
      notes: w.notes ?? null,
      sets: w.sets.map((s, i) => ({ set_number: i + 1, ...s })),
    })
  }
  if (seed.weighIns?.length) await db.insert(weightLog).values(seed.weighIns)
  if (seed.goalWeightKg !== undefined || seed.gender !== undefined) {
    await db.insert(userProfile).values({
      id: 1,
      ...(seed.goalWeightKg !== undefined ? { goal_weight_kg: seed.goalWeightKg } : {}),
      ...(seed.gender !== undefined ? { gender: seed.gender } : {}),
    })
  }
  if (seed.dailyMetrics?.length) await db.insert(dailyMetrics).values(seed.dailyMetrics)
  return stores
}

strengthStoreContract('postgres strength stores', load)

describe('postgres strength stores: what only the database can show', () => {
  it('create rolls the session back when its sets cannot be written', async () => {
    const { workouts: store } = await load({})
    // weight_kg is NOT NULL: the sets insert fails, so the workout row must not survive.
    await expect(
      store.create({
        date: '2026-01-31',
        exercise_id: 'squat',
        notes: null,
        sets: [{ set_number: 1, set_type: 'work', weight_kg: null as unknown as number, reps: 3 }],
      }),
    ).rejects.toThrow()
    expect(await store.inRange('2026-01-01', '2026-12-31')).toEqual([])
  })

  it('a draft save repairs a stored state that lost its drafts key', async () => {
    const { drafts } = await load({})
    await db
      .insert(workoutDraft)
      .values({ id: 1, state: {}, updated_at: '2026-01-31T09:00:00.000Z' })
    const saved = await drafts.save('squat', { completedCount: 1 }, '2026-01-31T10:00:00.000Z')
    expect(saved.state).toEqual({ drafts: { squat: { completedCount: 1 } } })
    const rows = (await db.execute(
      sql`select jsonb_object_keys(state) as keys from argo.workout_draft`,
    )) as unknown as Array<{ keys: string }>
    expect(rows.map((r) => r.keys)).toEqual(['drafts'])
  })

  it('removing a workout cascades to its sets', async () => {
    const { workouts: store } = await load({
      workouts: [
        {
          date: '2026-01-10',
          exercise_id: 'squat',
          sets: [{ set_type: 'work', weight_kg: 140, reps: 3 }],
        },
      ],
    })
    const [only] = await store.inRange('2026-01-01', '2026-12-31')
    await store.remove(only!.id)
    expect(await db.select().from(workoutSets)).toEqual([])
  })
})
