import { afterEach, beforeAll, describe, expect, it } from 'bun:test'
import { eq } from 'drizzle-orm'
import { db, runMigrations } from '../db/index.js'
import { dailyMetrics, garminActivities, syncControl } from '../db/schema.js'
import { parseEnv } from '../env.js'
import { fakeGarmin } from '../ports/fake-garmin.js'
import { FAKE_API_SECRET } from '../ports/fakes.js'
import { serverApp } from '../test/server-app.js'

beforeAll(async () => {
  await runMigrations()
})

// The migration chain may already hold the row: start every case from an idle one.
async function resetControlRow() {
  await db.delete(syncControl)
  await db.insert(syncControl).values({ id: 1 })
}

afterEach(async () => {
  await db.delete(dailyMetrics)
  await db.delete(garminActivities)
  await db.delete(syncControl)
})

const config = parseEnv({
  DATABASE_URL: 'postgres://fake.invalid/argo',
  API_SECRET: FAKE_API_SECRET,
  GARMIN_API_KEY: 'test-key',
})
const now = () => new Date('2026-03-10T12:00:00.000Z')

async function until(condition: () => Promise<boolean> | boolean) {
  for (let i = 0; i < 500; i += 1) {
    if (await condition()) return
    await Bun.sleep(10)
  }
  throw new Error('condition not met in 5 s')
}

describe('POST /daily-metrics/refresh', () => {
  it('runs one sync on the GarminSource port, starts no second one while it runs, and stores the result', async () => {
    await resetControlRow()
    const { promise: gate, resolve: release } = Promise.withResolvers<void>()
    const garmin = fakeGarmin({
      gate,
      metrics: [{ date: '2026-03-09', steps: 4000, resting_hr: 51 }],
      activities: [
        {
          activity_id: 7,
          date: '2026-03-09',
          start_time_local: '2026-03-09 08:00:00',
          type_key: 'running',
        },
      ],
    })
    const app = serverApp({ config, clock: now, garmin })
    const post = async () =>
      (await (
        await app.handle(new Request('http://localhost/daily-metrics/refresh', { method: 'POST' }))
      ).json()) as { in_progress: boolean }

    expect((await post()).in_progress).toBe(true)
    await until(() => garmin.calls.dailyMetrics.length === 1)
    expect((await post()).in_progress).toBe(true)
    expect(garmin.calls.dailyMetrics).toHaveLength(1)

    release()
    await until(async () => (await db.select().from(syncControl))[0]?.in_progress === 0)

    const [control] = await db.select().from(syncControl).where(eq(syncControl.id, 1))
    expect(control).toMatchObject({ last_status: 'ok' })
    expect(
      await db.select().from(dailyMetrics).where(eq(dailyMetrics.date, '2026-03-09')),
    ).toMatchObject([{ steps: 4000, resting_hr: 51, completed: 1 }])
    expect(await db.select().from(garminActivities)).toMatchObject([{ activity_id: 7 }])
  })

  it('syncs nothing without an API key and answers the stored status', async () => {
    const garmin = fakeGarmin({ metrics: [{ date: '2026-03-09', steps: 1 }] })
    const app = serverApp({
      config: parseEnv({
        DATABASE_URL: 'postgres://fake.invalid/argo',
        API_SECRET: FAKE_API_SECRET,
      }),
      clock: now,
      garmin,
    })
    const res = await app.handle(
      new Request('http://localhost/daily-metrics/refresh', { method: 'POST' }),
    )
    expect(res.status).toBe(200)
    expect(((await res.json()) as { in_progress: boolean }).in_progress).toBe(false)
    expect(garmin.calls.dailyMetrics).toHaveLength(0)
  })
})
