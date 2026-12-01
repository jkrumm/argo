import { describe, expect, test } from 'bun:test'
import { createApp } from '../app.js'
import { FAKE_API_SECRET, fakeDeps, fakeHardcover, fakeReadingLink } from '../ports/fakes.js'
import { shelfBook } from '../test/reading-seed.js'

const AUTH = { authorization: `Bearer ${FAKE_API_SECRET}` }

const call = (deps: ReturnType<typeof fakeDeps>, path: string, init: RequestInit = {}) =>
  createApp(deps).handle(
    new Request(`http://localhost${path}`, {
      ...init,
      // oxlint-disable-next-line typescript/no-misused-spread -- init.headers is a plain record in these calls; the spread is intended
      headers: { ...AUTH, 'content-type': 'application/json', ...init.headers },
    }),
  )

describe('reading routes (no database)', () => {
  test('every reading route answers 401 without the bearer token', async () => {
    const app = createApp(fakeDeps())
    for (const [method, path] of [
      ['GET', '/reading'],
      ['GET', '/reading/unmatched'],
      ['POST', '/reading/sync'],
      ['POST', '/reading/match'],
    ] as const) {
      const res = await app.handle(new Request(`http://localhost${path}`, { method }))
      expect(res.status).toBe(401)
    }
  })

  test('POST /reading/match rejects a body without bookKey before it reads anything', async () => {
    const res = await call(fakeDeps(), '/reading/match', { method: 'POST', body: '{}' })
    expect(res.status).toBe(422)
  })

  test('POST /reading/sync runs the shelf pull and asks for a shelf push', async () => {
    const readingLink = fakeReadingLink()
    const res = await call(fakeDeps({ readingLink }), '/reading/sync', { method: 'POST' })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ upserted: 0, errors: 0 })
    expect(readingLink.pushes).toBe(1)
  })

  test('POST /reading/sync counts a failing pull as an error, not as a 500', async () => {
    const hardcover = fakeHardcover({
      myShelf: async () => {
        throw new Error('hardcover is down')
      },
    })
    const res = await call(fakeDeps({ hardcover }), '/reading/sync', { method: 'POST' })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ upserted: 0, errors: 1 })
  })

  test('POST /reading/sync called during a run is skipped, not run twice', async () => {
    let release: () => void = () => {}
    let pulls = 0
    const hardcover = fakeHardcover({
      myShelf: async () => {
        pulls++
        await new Promise<void>((resolve) => (release = resolve))
        return []
      },
    })
    const deps = fakeDeps({ hardcover })
    const first = call(deps, '/reading/sync', { method: 'POST' })
    // oxlint-disable-next-line eslint/no-unmodified-loop-condition -- pulls is advanced by the fake's myShelf on another tick
    while (pulls === 0) await Bun.sleep(5)
    const second = await call(deps, '/reading/sync', { method: 'POST' })
    expect(await second.json()).toEqual({ upserted: 0, errors: 0 })
    release()
    expect(await (await first).json()).toEqual({ upserted: 0, errors: 0 })
    expect(pulls).toBe(1)
  })

  test('the sync reports the rows it pulled even when the store rejects them', async () => {
    const hardcover = fakeHardcover({ myShelf: async () => [shelfBook()] })
    const res = await call(fakeDeps({ hardcover }), '/reading/sync', { method: 'POST' })
    // fake deps have no database: the write fails, the pull still counts.
    expect(await res.json()).toEqual({ upserted: 1, errors: 1 })
  })
})
