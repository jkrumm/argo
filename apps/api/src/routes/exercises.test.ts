import { describe, expect, it } from 'bun:test'
import { strengthApp } from '../test/strength-app.js'

describe('GET /exercises', () => {
  it('answers 401 without the bearer and 401 for a wrong one', async () => {
    const { call } = strengthApp()
    expect((await call('/exercises', { token: null })).status).toBe(401)
    expect((await call('/exercises', { token: 'nope' })).status).toBe(401)
  })

  it('lists the catalog in the curated order with its total', async () => {
    const { call } = strengthApp()
    const res = await call('/exercises')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: Array<{ id: string }>; total: number }
    expect(body.total).toBe(4)
    expect(body.data.map((e) => e.id)).toEqual(['bench_press', 'squat', 'deadlift', 'pull_ups'])
  })

  it('sorts by name descending and pages without changing the total', async () => {
    const { call } = strengthApp()
    const res = await call('/exercises?sort=name&order=desc&limit=2&page=2')
    const body = (await res.json()) as { data: Array<{ id: string }>; total: number }
    // Squat, Pull-ups, Deadlift, Bench Press -> page 2 of size 2
    expect(body.data.map((e) => e.id)).toEqual(['deadlift', 'bench_press'])
    expect(body.total).toBe(4)
  })

  it('rejects a limit above 200', async () => {
    const { call } = strengthApp()
    expect((await call('/exercises?limit=201')).status).toBe(422)
  })
})
