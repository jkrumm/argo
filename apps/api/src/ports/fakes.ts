import type { Db } from '../db/index.js'
import { parseEnv } from '../env.js'
import { createLiveSnapshotStore } from '../lib/walking-pad-live.js'
import type { AppDeps, Logger } from './deps.js'
import type { ChParams, ClickHouse, UptimeKumaSnapshot, UptimeSnapshot } from './ops.js'
import type {
  FinanceService,
  ModelPick,
  PaperCall,
  PaperCli,
  PaperDirs,
  PaperResult,
} from './relays.js'
import type { WalkingPadStore } from './walking-pad.js'

export const FAKE_API_SECRET = 'fake-secret'

export const fakeConfig = () =>
  parseEnv({ DATABASE_URL: 'postgres://fake.invalid/argo', API_SECRET: FAKE_API_SECRET })

// A store has no fake: a test that needs the database is a `*.server.test.ts` on a real Postgres.
const noDatabase = new Proxy({} as Db, {
  get: (_, key) => {
    throw new Error(`fake deps have no database (read ${String(key)})`)
  },
})

export const silent: Logger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }

const serviceDown = () => Response.json({ error: 'service unavailable' }, { status: 503 })

export type FinanceCall = { method: keyof FinanceService; args: unknown[] }

/** `fin serve` in memory: every call is recorded and answered by `reply` (default: 503). */
export function fakeFinance(
  reply: (call: FinanceCall) => Response | Promise<Response> = serviceDown,
): FinanceService & { calls: FinanceCall[] } {
  const calls: FinanceCall[] = []
  const answer = async (method: keyof FinanceService, ...args: unknown[]) => {
    const call = { method, args }
    calls.push(call)
    return reply(call)
  }
  return {
    calls,
    status: () => answer('status'),
    unlock: (body) => answer('unlock', body),
    lock: () => answer('lock'),
    sync: () => answer('sync'),
    syncRuns: (search) => answer('syncRuns', search),
    read: (rest, search) => answer('read', rest, search),
    write: (path, body) => answer('write', path, body),
    stream: (request) => answer('stream', request),
  }
}

/** modelpick in memory: counts its calls and answers with `reply` (default: 503). */
export function fakeModelPick(
  reply: () => Response | Promise<Response> = serviceDown,
): ModelPick & { calls: number } {
  const fake = { calls: 0, efficiency: async () => (fake.calls++, reply()) }
  return fake
}

/**
 * The `paper` CLI in memory: `answers` maps a verb (`scan status`) to what the adapter would have
 * returned; a verb without an answer is `unavailable`. Calls are recorded as the argv after `paper`.
 */
export function fakePaperCli(
  answers: Record<string, PaperResult<unknown>> = {},
  options: { dirs?: PaperDirs | null; servable?: (path: string) => string | null } = {},
): PaperCli & { calls: (readonly string[])[] } {
  const calls: (readonly string[])[] = []
  return {
    calls,
    async run<T>(call: PaperCall<T>) {
      calls.push(call.args)
      const answer = answers[call.verb] ?? {
        kind: 'unavailable' as const,
        message: `the fake paper has no answer for ${call.verb}`,
      }
      return answer as PaperResult<T>
    },
    servable: async (path) => options.servable?.(path) ?? null,
    brainText: async () => ({ kind: 'unavailable', message: 'the fake paper has no text' }),
    dirs: async () => options.dirs ?? null,
  }
}

// Same for the walking pad's session store: a test of its routes passes a stub with the answers it needs.
const noWalkingPadStore = new Proxy({} as WalkingPadStore, {
  get: (_, key) => {
    throw new Error(`fake deps have no walking pad store (read ${String(key)})`)
  },
})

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
    finance: fakeFinance(),
    modelpick: fakeModelPick(),
    paper: fakePaperCli(),
    walkingPad: noWalkingPadStore,
    // In memory in production too, so the real one is the fake.
    walkingPadLive: createLiveSnapshotStore(),
    ...overrides,
  }
}
