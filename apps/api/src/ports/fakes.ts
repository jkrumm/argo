import type { Db } from '../db/index.js'
import { parseEnv } from '../env.js'
import type { AppDeps, Logger } from './deps.js'

export const FAKE_API_SECRET = 'fake-secret'

export const fakeConfig = () =>
  parseEnv({ DATABASE_URL: 'postgres://fake.invalid/argo', API_SECRET: FAKE_API_SECRET })

// A store has no fake: a test that needs the database is a `*.server.test.ts` on a real Postgres.
const noDatabase = new Proxy({} as Db, {
  get: (_, key) => {
    throw new Error(`fake deps have no database (read ${String(key)})`)
  },
})

const silent: Logger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }

export function fakeDeps(overrides: Partial<AppDeps> = {}): AppDeps {
  return {
    config: fakeConfig(),
    db: noDatabase,
    clock: () => new Date('2026-01-01T00:00:00.000Z'),
    log: silent,
    ...overrides,
  }
}
