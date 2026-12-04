import { afterEach, describe, expect, it } from 'bun:test'
import { useServerDatabase } from '../test/server-database.js'
import { eq } from 'drizzle-orm'
import { dailyMetrics, garminActivities, syncControl } from '../db/schema.js'
import { parseEnv } from '../env.js'
import { fakeGarmin } from '../ports/fake-garmin.js'
import { FAKE_API_SECRET, silent } from '../ports/fakes.js'
import { createGarminSync } from './garmin-sync.js'

const db = useServerDatabase()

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
  GARMIN_BACKFILL_DAYS: '7',
  GARMIN_ACTIVITIES_INITIAL_BACKFILL_DAYS: '60',
})
const clock = () => new Date('2026-03-10T12:00:00.000Z')
const syncOver = (garmin: ReturnType<typeof fakeGarmin>) =>
  createGarminSync({ db, garmin, config, clock, log: silent })

describe('the Garmin sync over a GarminSource', () => {
  it('asks for the backfill window and today, stores the days and marks old days completed', async () => {
    await resetControlRow()
    const garmin = fakeGarmin({
      metrics: [
        { date: '2026-03-08', steps: 100 },
        { date: '2026-03-10', steps: 300 },
      ],
    })
    const result = await syncOver(garmin).run('test')

    expect(result).toMatchObject({ errors: 0, daysSynced: 2 })
    expect(garmin.calls.dailyMetrics).toEqual([{ from: '2026-03-03', to: '2026-03-10' }])
    // an empty activities table widens the activities window to the initial backfill
    expect(garmin.calls.activities).toEqual([{ from: '2026-01-09', to: '2026-03-10' }])
    const rows = await db.select().from(dailyMetrics).orderBy(dailyMetrics.date)
    expect(rows.map((r) => [r.date, r.completed])).toEqual([
      ['2026-03-08', 1],
      ['2026-03-10', 0],
    ])
    const [control] = await db.select().from(syncControl)
    expect(control).toMatchObject({ in_progress: 0, last_status: 'ok' })
  })

  it('overwrites a stored day only with non-null values', async () => {
    await resetControlRow()
    await db.insert(dailyMetrics).values({ date: '2026-03-09', steps: 500, resting_hr: 50 })
    await syncOver(
      fakeGarmin({ metrics: [{ date: '2026-03-09', steps: 900, resting_hr: null }] }),
    ).run('test')

    const [row] = await db.select().from(dailyMetrics).where(eq(dailyMetrics.date, '2026-03-09'))
    expect(row).toMatchObject({ steps: 900, resting_hr: 50 })
  })

  it('reopens a completed day whose endpoint call failed', async () => {
    await resetControlRow()
    await db.insert(dailyMetrics).values({ date: '2026-03-08', steps: 100, completed: 1 })
    await syncOver(fakeGarmin({ failedDays: ['2026-03-08'] })).run('test')

    const [row] = await db.select().from(dailyMetrics).where(eq(dailyMetrics.date, '2026-03-08'))
    expect(row?.completed).toBe(0)
  })

  it('records an error status when every daily call failed', async () => {
    await resetControlRow()
    const result = await syncOver(fakeGarmin({ outage: true })).run('test')

    expect(result.errors).toBe(1)
    const [control] = await db.select().from(syncControl)
    expect(control).toMatchObject({ last_status: 'error' })
  })

  it('records an error status when the source fails', async () => {
    await resetControlRow()
    const garmin = fakeGarmin()
    garmin.dailyMetrics = async () => {
      throw new Error('upstream down')
    }
    const result = await syncOver(garmin).run('test')

    expect(result.errors).toBe(1)
    const [control] = await db.select().from(syncControl)
    expect(control).toMatchObject({ last_status: 'error' })
  })
})
