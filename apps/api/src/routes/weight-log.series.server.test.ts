import { describe, it, expect, afterEach } from 'bun:test'
import { useServerDatabase } from '../test/server-database.js'
import { serverApp } from '../test/server-app.js'
import { weightLog } from '../db/schema.js'

const db = useServerDatabase()

type WeightSeries = {
  points: Array<{ date: string; weightKg: number }>
}

describe('GET /weight-log/series', () => {
  afterEach(async () => {
    await db.delete(weightLog)
  })

  it('returns one point per distinct date', async () => {
    await db.insert(weightLog).values([
      { date: '2025-03-01', weight_kg: 82 },
      { date: '2025-03-08', weight_kg: 81.5 },
      { date: '2025-03-15', weight_kg: 81 },
    ])

    const app = serverApp(db)
    const res = await app.handle(
      new Request('http://localhost/weight-log/series?from=2025-03-01&to=2025-03-31'),
    )
    expect(res.status).toBe(200)
    const body = (await res.json()) as WeightSeries
    expect(body.points).toEqual([
      { date: '2025-03-01', weightKg: 82 },
      { date: '2025-03-08', weightKg: 81.5 },
      { date: '2025-03-15', weightKg: 81 },
    ])
  })
})
