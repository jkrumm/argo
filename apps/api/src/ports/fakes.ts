import { createHealth } from 'basalt-server/lifecycle'
import type { Db } from '../db/index.js'
import { parseEnv } from '../env.js'
import { createBookStore } from '../lib/book-store.js'
import { createReadingJobs } from '../lib/reading-jobs.js'
import { fakeAstroSources } from './astro-fakes.js'
import { createLiveSnapshotStore } from '../lib/walking-pad-live.js'
import { fakeGarmin, fakeGarminSync } from './fake-garmin.js'
import type { AppDeps, Logger } from './deps.js'
import type {
  Hardcover,
  MatchJudge,
  ReadingLink,
  UserBookCreateInput,
  UserBookUpdateInput,
} from './reading.js'
import type { ChParams, ClickHouse, UptimeKumaSnapshot, UptimeSnapshot } from './ops.js'
import type {
  FinanceService,
  ModelPick,
  PaperCall,
  PaperCli,
  PaperDirs,
  PaperResult,
} from './relays.js'
import type { MailCleanup, MailCore } from '../clients/mail-core.js'
import type { WalkingPadStore } from './walking-pad.js'
import type {
  GoogleCalendar,
  LabelRecord,
  LabelsStore,
  M365,
  TickTick,
  TickTickAnswer,
} from './productivity.js'
import { fakeStrength } from './fake-strength.js'
import { fakeUsageSource } from './usage-fake.js'

export { fakeUsageSource }

export const FAKE_API_SECRET = 'fake-secret'

export const fakeConfig = () =>
  parseEnv({ DATABASE_URL: 'postgres://fake.invalid/argo', API_SECRET: FAKE_API_SECRET })

// A store has no fake: a test that needs the database is a `*.server.test.ts` on a real Postgres.
// oxlint-disable-next-line typescript/no-unsafe-class-instance-assignment -- a Proxy stand-in: any access throws, no real Db is built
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

/** A Hardcover with an empty shelf that records its writes in `calls`; each method can be replaced. */
export function fakeHardcover(overrides: Partial<Hardcover> = {}): Hardcover & {
  calls: {
    updateUserBook: Array<[number, UserBookUpdateInput]>
    insertUserBook: UserBookCreateInput[]
  }
} {
  const calls = {
    updateUserBook: [] as Array<[number, UserBookUpdateInput]>,
    insertUserBook: [] as UserBookCreateInput[],
  }
  let nextUserBookId = 9000
  return {
    searchBook: async () => [],
    fetchBook: async () => null,
    updateUserBook: async (id, object) => {
      calls.updateUserBook.push([id, object])
    },
    insertUserBook: async (object) => {
      calls.insertUserBook.push(object)
      return nextUserBookId++
    },
    myShelf: async () => [],
    ...overrides,
    calls,
  }
}

/** A homelab link with nothing to pull; `pushes` counts the shelf pushes asked for. */
export function fakeReadingLink(
  overrides: Partial<ReadingLink> = {},
): ReadingLink & { pushes: number } {
  const link = {
    pushes: 0,
    pullStats: async () => false,
    pullForPageOpen: async () => {},
    pushShelf: () => {
      link.pushes++
    },
    ...overrides,
  }
  return link
}

/** A judge that never picks a candidate. */
export const fakeMatchJudge = (): MatchJudge => async () => null

export function fakeDeps(overrides: Partial<AppDeps> = {}): AppDeps {
  const { calls: _calls, ...strength } = fakeStrength()
  const core = {
    config: fakeConfig(),
    db: noDatabase,
    clock: () => new Date('2026-01-01T00:00:00.000Z'),
    log: silent,
    health: createHealth('fake-sha'),
    astro: fakeAstroSources(),
    clickhouse: fakeClickHouse(),
    uptime: fakeUptimeSnapshot(),
    garmin: fakeGarmin(),
    garminSync: fakeGarminSync(),
    finance: fakeFinance(),
    modelpick: fakeModelPick(),
    paper: fakePaperCli(),
    walkingPad: noWalkingPadStore,
    // In memory in production too, so the real one is the fake.
    walkingPadLive: createLiveSnapshotStore(),
    googleCalendar: fakeGoogleCalendar(),
    mail: fakeMailCore(),
    mailCleanup: fakeMailCleanup(),
    m365: fakeM365(),
    m365Labels: fakeLabelsStore(),
    ticktick: fakeTickTick(),
    ...strength,
    usage: fakeUsageSource(),
    ...overrides,
  }
  const reading = {
    hardcover: fakeHardcover(),
    books: createBookStore(core.db),
    readingLink: fakeReadingLink(),
    matchJudge: fakeMatchJudge(),
    ...overrides,
  }
  return {
    ...reading,
    readingJobs: createReadingJobs({ ...core, ...reading }),
    ...core,
    ...overrides,
  }
}

/** A call a fake port received: the method and its arguments, in order. */
export type Calls = Array<[method: string, ...args: unknown[]]>

/** No events; `listEvents` answers from `overrides`. */
export function fakeGoogleCalendar(overrides: Partial<GoogleCalendar> = {}) {
  const calls: Calls = []
  const port: GoogleCalendar = {
    listEvents: async (days, from) => {
      calls.push(['listEvents', days, from])
      return []
    },
    ...overrides,
  }
  return Object.assign(port, { calls })
}

/** An empty mailbox: no topics, no unknown topic, a digest of zeros; pass the methods a test needs. */
export function fakeMailCore(overrides: Partial<MailCore> = {}) {
  const calls: Calls = []
  const port: MailCore = {
    listTopics: async (filters) => {
      calls.push(['listTopics', filters])
      return { rows: [], nextCursor: null }
    },
    getTopic: async (id) => {
      calls.push(['getTopic', id])
      return null
    },
    digest: async (days) => {
      calls.push(['digest', days])
      return {
        days,
        counts: { needsMe: 0, worthReading: 0, records: 0, noise: 0 },
        needsMeTopics: 0,
        needsMeCapped: false,
      }
    },
    ...overrides,
  }
  return Object.assign(port, { calls })
}

/** Not configured and never reached; pass `configured` and `forward` to answer. */
export function fakeMailCleanup(overrides: Partial<MailCleanup> = {}) {
  const calls: Calls = []
  const port: MailCleanup = {
    configured: false,
    forward: async (request) => {
      calls.push(['forward', request])
      return { status: 200, body: '{}', contentType: 'application/json' }
    },
    ...overrides,
  }
  return Object.assign(port, { calls })
}

/** Every read answers empty and `seedTokens` keeps nothing; pass the methods a test needs. */
export function fakeM365(overrides: Partial<M365> = {}) {
  const calls: Calls = []
  const record =
    <T>(method: string, answer: T) =>
    async (...args: unknown[]) => {
      calls.push([method, ...args])
      return answer
    }
  const port: M365 = {
    seedTokens: record('seedTokens', undefined),
    listUpcomingCalendarEvents: record('listUpcomingCalendarEvents', []),
    listJoinedTeams: record('listJoinedTeams', []),
    listTeamChannels: record('listTeamChannels', []),
    listChats: record('listChats', []),
    listChatMessages: record('listChatMessages', []),
    listChannelMessages: record('listChannelMessages', []),
    ...overrides,
  }
  return Object.assign(port, { calls })
}

/** The labels in memory, newest update first, with the file store's answers. */
export function fakeLabelsStore(initial: LabelRecord[] = []): LabelsStore {
  const labels = new Map(initial.map((record) => [record.sourceId, record]))
  let tick = 0
  const stamp = () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)).toISOString()
  return {
    listLabels: (filter) =>
      [...labels.values()]
        .filter((record) => !filter?.label || record.label === filter.label)
        .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    upsertLabel: async (input) => {
      const record: LabelRecord = { ...input, updatedAt: stamp() }
      labels.set(record.sourceId, record)
      return record
    },
    deleteLabel: async (sourceId) => labels.delete(sourceId),
    renameTag: async (from, to) => {
      let moved = 0
      for (const record of labels.values()) {
        if (record.label !== from) continue
        record.label = to
        record.updatedAt = stamp()
        moved++
      }
      return moved
    },
    deleteTag: async (tag) => {
      let removed = 0
      for (const [id, record] of labels) {
        if (record.label !== tag) continue
        labels.delete(id)
        removed++
      }
      return removed
    },
  }
}

/** An SDK answer: `status` is the upstream's, `body` lands in `data` on 2xx and in `error` otherwise. */
export const tickTickAnswer = (status: number, body: unknown = {}): TickTickAnswer =>
  status >= 200 && status < 300
    ? { data: body, response: new Response(null, { status }) }
    : { error: body, response: new Response(null, { status }) }

/** Every call succeeds with an empty body; pass the methods a test needs. */
export function fakeTickTick(overrides: Partial<TickTick> = {}) {
  const calls: Calls = []
  const record =
    <T>(method: string, answer: () => T) =>
    async (...args: unknown[]) => {
      calls.push([method, ...args])
      return answer()
    }
  const port: TickTick = {
    getProjects: record('getProjects', () => tickTickAnswer(200, [])),
    getProjectData: record('getProjectData', () => tickTickAnswer(200, { tasks: [] })),
    createTask: record('createTask', () => tickTickAnswer(200, { id: 't1' })),
    updateTask: record('updateTask', () => Response.json({ id: 't1' })),
    completeTask: record('completeTask', () => tickTickAnswer(200)),
    deleteTask: record('deleteTask', () => tickTickAnswer(200)),
    ...overrides,
  }
  return Object.assign(port, { calls })
}
