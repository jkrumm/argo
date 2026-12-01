import { describe, expect, it } from 'bun:test'
import { strengthApp } from '../test/strength-app.js'

const BENCH = {
  date: '2026-01-31',
  sets: [{ set_type: 'work', weight_kg: 100, reps: 5 }],
  completedCount: 1,
}
const SQUAT = {
  date: '2026-01-31',
  sets: [{ set_type: 'work', weight_kg: 140, reps: 3 }],
  completedCount: 0,
}
const NOW = '2026-01-31T12:00:00.000Z'

describe('/workout-draft over the fake store', () => {
  it('is behind the guard', async () => {
    const { call } = strengthApp()
    expect((await call('/workout-draft', { token: null })).status).toBe(401)
  })

  it('answers an empty map before anything was drafted', async () => {
    const { call } = strengthApp()
    expect(await (await call('/workout-draft')).json()).toEqual({ drafts: {}, updated_at: null })
  })

  it('stamps updated_at server-side and keeps the other exercises untouched', async () => {
    const { call } = strengthApp()
    await call('/workout-draft/bench_press', { method: 'PUT', body: BENCH })
    const res = await call('/workout-draft/squat', { method: 'PUT', body: SQUAT })
    expect(await res.json()).toEqual({
      drafts: {
        bench_press: { ...BENCH, updated_at: NOW },
        squat: { ...SQUAT, updated_at: NOW },
      },
      updated_at: NOW,
    })
  })

  it('clears one exercise and treats a missing draft as already cleared', async () => {
    const { call } = strengthApp()
    expect(await (await call('/workout-draft/bench_press', { method: 'DELETE' })).json()).toEqual({
      drafts: {},
      updated_at: null,
    })
    await call('/workout-draft/bench_press', { method: 'PUT', body: BENCH })
    await call('/workout-draft/squat', { method: 'PUT', body: SQUAT })
    const cleared = (await (
      await call('/workout-draft/bench_press', { method: 'DELETE' })
    ).json()) as {
      drafts: Record<string, unknown>
    }
    expect(Object.keys(cleared.drafts)).toEqual(['squat'])
  })

  it('does not offer a draft older than 12 hours', async () => {
    // Written at 00:00, read at 13:00: past the 12-hour expiry.
    const later = strengthApp({}, new Date('2026-01-31T13:00:00.000Z'))
    await later.strength.drafts.save(
      'bench_press',
      { ...BENCH, updated_at: '2026-01-31T00:00:00.000Z' },
      '2026-01-31T00:00:00.000Z',
    )
    const body = (await (await later.call('/workout-draft')).json()) as { drafts: object }
    expect(body.drafts).toEqual({})
  })

  it('rejects a draft with an out-of-range rep count', async () => {
    const { call } = strengthApp()
    const bad = { ...BENCH, sets: [{ set_type: 'work', weight_kg: 100, reps: 101 }] }
    expect((await call('/workout-draft/bench_press', { method: 'PUT', body: bad })).status).toBe(
      422,
    )
  })
})
