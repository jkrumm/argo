import type { Db } from '../db/index.js'
import { parseEnv } from '../env.js'
import type { AppDeps, Logger } from './deps.js'
import type { ChParams, ClickHouse, UptimeKumaSnapshot, UptimeSnapshot } from './ops.js'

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

export type FakeClickHouse = ClickHouse & {
  calls: { name: string; sql: string; params: ChParams }[]
}

/**
 * A recording ClickHouse: `answer(name)` returns the rows of the query called `name`. With `fail`, every
 * query throws as an unreachable server does; with `configured: false`, as an unconfigured one does.
 */
export function fakeClickHouse(
  options: {
    answer?: (name: string) => unknown[]
    fail?: boolean
    configured?: boolean
  } = {},
): FakeClickHouse {
  const { answer = () => [], fail = false, configured = true } = options
  const calls: FakeClickHouse['calls'] = []
  return {
    calls,
    configured,
    async query<Row>(name: string, sql: string, params: ChParams = {}) {
      if (!configured) throw new Error('ClickHouse is not configured')
      calls.push({ name, sql, params })
      if (fail) throw new Error('ClickHouse unreachable')
      return answer(name) as Row[]
    },
  }
}

export const warmingSnapshot: UptimeKumaSnapshot = {
  status: 'warming',
  lastUpdatedAt: null,
  staleSince: null,
  lastError: null,
  monitors: [],
}

/** The snapshot the route reads, fixed by the test (the poller that fills it is not involved). */
export function fakeUptimeSnapshot(snapshot: UptimeKumaSnapshot = warmingSnapshot): UptimeSnapshot {
  return { getSnapshot: () => snapshot }
}

export function fakeDeps(overrides: Partial<AppDeps> = {}): AppDeps {
  return {
    config: fakeConfig(),
    db: noDatabase,
    clock: () => new Date('2026-01-01T00:00:00.000Z'),
    log: silent,
    clickhouse: fakeClickHouse(),
    uptime: fakeUptimeSnapshot(),
    ...overrides,
  }
}
