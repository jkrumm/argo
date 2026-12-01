import { describe, expect, it } from 'bun:test'
import { strengthApp } from '../test/strength-app.js'

const HOME = {
  activeId: 'home',
  profiles: [
    {
      id: 'home',
      name: 'Home Gym',
      bars: [{ id: 'olympic', name: 'Olympic Barbell', weight_kg: 10 }],
      plates: [{ weight_kg: 15, count: 4 }],
      defaultBarId: 'olympic',
      exercises: { bench_press: { mode: 'barbell', barId: 'olympic' } },
    },
  ],
}

describe('/gym over the fake store', () => {
  it('is behind the guard', async () => {
    const { call } = strengthApp()
    expect((await call('/gym', { token: null })).status).toBe(401)
  })

  it('reports an un-seeded config as null, not an error', async () => {
    const { call } = strengthApp()
    const res = await call('/gym')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ state: null, updated_at: null })
  })

  it('stamps the write with the clock and reads the same state back', async () => {
    const { call } = strengthApp()
    const put = await call('/gym', { method: 'PUT', body: HOME })
    expect(put.status).toBe(200)
    expect(await put.json()).toEqual({ state: HOME, updated_at: '2026-01-31T12:00:00.000Z' })
    expect(await (await call('/gym')).json()).toEqual({
      state: HOME,
      updated_at: '2026-01-31T12:00:00.000Z',
    })
  })

  it('rejects a zero-weight bar before it reaches the store', async () => {
    const { call, strength } = strengthApp()
    const bad = {
      ...HOME,
      profiles: [{ ...HOME.profiles[0], bars: [{ id: 'o', name: 'O', weight_kg: 0 }] }],
    }
    expect((await call('/gym', { method: 'PUT', body: bad })).status).toBe(422)
    expect(await strength.gym.read()).toBeUndefined()
  })
})
