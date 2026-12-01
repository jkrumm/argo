import { describe, expect, it } from 'bun:test'
import { createApp } from '../app.js'
import { FAKE_API_SECRET, fakeDeps } from '../ports/fakes.js'

// Fake deps have no database: every case here is answered before a handler would read one.
const app = createApp(fakeDeps())

const call = (method: string, path: string, body?: unknown, auth = true) =>
  app.handle(
    new Request(`http://localhost${path}`, {
      method,
      headers: {
        ...(auth ? { Authorization: `Bearer ${FAKE_API_SECRET}` } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  )

const windowed = [
  '/daily-metrics/summary',
  '/daily-metrics/series',
  '/recovery',
  '/recovery/series',
  '/training-load',
  '/fitness-direction',
  '/weight-log/summary',
  '/weight-log/series',
  '/skinfold-log/summary',
  '/skinfold-log/series',
]

const allRoutes: Array<[string, string]> = [
  ...windowed.map((p): [string, string] => ['GET', p]),
  ['GET', '/daily-metrics/sync-status'],
  ['POST', '/daily-metrics/refresh'],
  ['GET', '/activities'],
  ['GET', '/skinfold-log'],
  ['POST', '/weight-log'],
  ['POST', '/skinfold-log'],
  ['DELETE', '/skinfold-log/1'],
  ['GET', '/user-profile'],
  ['PUT', '/user-profile'],
]

describe('Garmin Health routes behind the guard', () => {
  it.each(allRoutes)('%s %s answers 401 without a token', async (method, path) => {
    expect((await call(method, path, undefined, false)).status).toBe(401)
  })
})

describe('Garmin Health request validation', () => {
  it.each(windowed)('GET %s rejects a window that is not a calendar date', async (path) => {
    expect((await call('GET', `${path}?from=2026-02-31`)).status).toBe(422)
  })

  it('PUT /user-profile rejects a height outside 100–250 cm', async () => {
    expect((await call('PUT', '/user-profile', { height_cm: 20 })).status).toBe(422)
  })

  it('POST /weight-log rejects a weight outside 30–300 kg', async () => {
    expect((await call('POST', '/weight-log', { date: '2026-01-01', weight_kg: 5 })).status).toBe(
      422,
    )
  })
})
