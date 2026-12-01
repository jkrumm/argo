import { afterEach, beforeAll, describe, expect, it } from 'bun:test'
import { db, runMigrations } from '../db/index.js'
import {
  dailyMetrics,
  garminActivities,
  skinfoldLog,
  userProfile,
  weightLog,
} from '../db/schema.js'
import { serverApp } from '../test/server-app.js'

beforeAll(async () => {
  await runMigrations()
})

afterEach(async () => {
  await db.delete(dailyMetrics)
  await db.delete(garminActivities)
  await db.delete(weightLog)
  await db.delete(skinfoldLog)
  await db.delete(userProfile)
})

const app = serverApp()
const get = (path: string) => app.handle(new Request(`http://localhost${path}`))
const send = (method: string, path: string, body?: unknown) =>
  app.handle(
    new Request(`http://localhost${path}`, {
      method,
      ...(body === undefined
        ? {}
        : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    }),
  )

describe('GET /daily-metrics/series', () => {
  it('returns one point per day, oldest first, with the derived bbNet and activityScore', async () => {
    await db.insert(dailyMetrics).values([
      {
        date: '2025-04-02',
        steps: 1000,
        bb_charged: 70,
        bb_drained: 40,
        vigorous_intensity_min: 10,
        moderate_intensity_min: 20,
      },
      { date: '2025-04-01', hrv_last_night_avg: 48, bb_charged: 60 },
    ])
    const res = await get('/daily-metrics/series?from=2025-04-01&to=2025-04-30')
    expect(res.status).toBe(200)
    const { points } = (await res.json()) as {
      points: Array<{
        date: string
        hrv: number | null
        bbNet: number | null
        activityScore: number | null
      }>
    }
    expect(points.map((p) => p.date)).toEqual(['2025-04-01', '2025-04-02'])
    expect(points[0]).toMatchObject({ hrv: 48, bbNet: null })
    expect(points[1]).toMatchObject({ bbNet: 30 })
    // vigorous×8 + moderate×4; the 1000 steps are all covered by the intensity minutes, so no walking score
    expect(points[1]!.activityScore).toBe(10 * 8 + 20 * 4)
  })
})

describe('GET /daily-metrics/sync-status', () => {
  it('answers the idle state when no sync has run', async () => {
    const res = await get('/daily-metrics/sync-status')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      refresh_requested: false,
      in_progress: false,
      last_started_at: null,
      last_completed_at: null,
      last_status: null,
      last_message: null,
    })
  })
})

const row = (activity_id: number, date: string, calories: number) => ({
  activity_id,
  date,
  start_time_local: `${date} 08:00:00`,
  type_key: 'running',
  calories,
})

describe('GET /activities', () => {
  it('pages newest first, filters by date and sorts by a column', async () => {
    await db
      .insert(garminActivities)
      .values([row(1, '2025-05-01', 300), row(2, '2025-05-02', 500), row(3, '2025-05-03', 400)])

    const all = (await (await get('/activities')).json()) as {
      data: Array<{ activity_id: number }>
      total: number
    }
    expect(all.total).toBe(3)
    expect(all.data.map((a) => a.activity_id)).toEqual([3, 2, 1])

    const filtered = (await (
      await get('/activities?dateFrom=2025-05-02&limit=1')
    ).json()) as typeof all
    expect(filtered.total).toBe(2)
    expect(filtered.data.map((a) => a.activity_id)).toEqual([3])

    const byCalories = (await (
      await get('/activities?sort=calories&order=asc')
    ).json()) as typeof all
    expect(byCalories.data.map((a) => a.activity_id)).toEqual([1, 3, 2])
  })
})

describe('/weight-log', () => {
  it('POST replaces the entry of a day instead of adding a second one', async () => {
    const first = await send('POST', '/weight-log', { date: '2025-06-01', weight_kg: 82 })
    expect(first.status).toBe(201)
    const second = await send('POST', '/weight-log', { date: '2025-06-01', weight_kg: 81 })
    expect(second.status).toBe(201)
    expect(((await second.json()) as { id: number }).id).toBe(
      ((await first.json()) as { id: number }).id,
    )

    const series = (await (
      await get('/weight-log/series?from=2025-06-01&to=2025-06-30')
    ).json()) as {
      points: Array<{ date: string; weightKg: number }>
    }
    expect(series.points).toEqual([{ date: '2025-06-01', weightKg: 81 }])
  })
})

describe('/skinfold-log', () => {
  it('POST stores a session, GET lists it and DELETE removes a reading', async () => {
    const posted = await send('POST', '/skinfold-log', {
      date: '2025-07-01',
      readings: [
        { site: 'abdominal', value_mm: 20 },
        { site: 'suprailiac', value_mm: 15 },
      ],
    })
    expect(posted.status).toBe(201)
    expect(await posted.json()).toEqual({ date: '2025-07-01', upserted: 2 })

    const list = (await (await get('/skinfold-log')).json()) as {
      data: Array<{ id: number; site: string }>
      total: number
    }
    expect(list.total).toBe(2)

    const target = list.data.find((r) => r.site === 'abdominal')!
    expect((await send('DELETE', `/skinfold-log/${target.id}`)).status).toBe(200)
    const after = (await (await get('/skinfold-log')).json()) as typeof list
    expect(after.data.map((r) => r.site)).toEqual(['suprailiac'])
  })
})

describe('/user-profile', () => {
  it('GET creates the empty profile on first access', async () => {
    const res = await get('/user-profile')
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ id: 1, height_cm: null, gender: null })
  })

  it('PUT changes only the given keys', async () => {
    await send('PUT', '/user-profile', { height_cm: 180, gender: 'male' })
    const res = await send('PUT', '/user-profile', { goal_weight_kg: 78 })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ height_cm: 180, gender: 'male', goal_weight_kg: 78 })
  })
})
