import { beforeAll, describe, expect, it } from 'bun:test'
import { createApp } from '../app.js'
import { runMigrations } from '../db/index.js'
import { strengthServerDeps } from '../test/strength-server.js'

beforeAll(async () => {
  await runMigrations()
})

const deps = strengthServerDeps()
const app = createApp(deps)

const get = (token: string) =>
  app.handle(
    new Request('http://localhost/exercises', { headers: { Authorization: `Bearer ${token}` } }),
  )

describe('GET /exercises bearer', () => {
  it('answers 401 for a wrong bearer and 200 for the right one', async () => {
    expect((await get(`${deps.config.API_SECRET}x`)).status).toBe(401)
    expect((await get(deps.config.API_SECRET)).status).toBe(200)
  })
})
