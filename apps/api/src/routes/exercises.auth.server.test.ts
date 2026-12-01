import { beforeAll, describe, expect, it } from 'bun:test'
import { app } from '../test/app.js'
import { runMigrations } from '../db/index.js'
import { env } from '../env.js'

beforeAll(async () => {
  await runMigrations()
})

const get = (token: string) =>
  app.handle(
    new Request('http://localhost/exercises', { headers: { Authorization: `Bearer ${token}` } }),
  )

describe('GET /exercises bearer', () => {
  it('answers 401 for a wrong bearer and 200 for the right one', async () => {
    expect((await get(`${env.API_SECRET}x`)).status).toBe(401)
    expect((await get(env.API_SECRET)).status).toBe(200)
  })
})
