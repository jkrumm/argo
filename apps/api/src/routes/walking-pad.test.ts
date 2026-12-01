import { describe, expect, it } from 'bun:test'
import { createApp } from '../app.js'
import { FAKE_API_SECRET, fakeDeps } from '../ports/fakes.js'
import type {
  WalkingPadAchievementRecord,
  WalkingPadSessionRecord,
  WalkingPadStore,
} from '../ports/walking-pad.js'

// The routes against fakeDeps: the session store is a stub that answers what each test needs and records what
// it was asked. Its SQL is pinned on a real Postgres in walking-pad.server.test.ts.

const NOW = new Date('2026-03-20T12:00:00.000Z')
const UUID_A = '11111111-1111-4111-8111-111111111111'
const UUID_B = '22222222-2222-4222-8222-222222222222'

const record = (
  uuid: string,
  startedAt: string,
  overrides: Partial<WalkingPadSessionRecord> = {},
): WalkingPadSessionRecord => ({
  uuid,
  started_at: startedAt,
  ended_at: startedAt,
  duration_s: 600,
  distance_m: 800,
  steps: 1000,
  avg_speed_kmh: 4.8,
  max_speed_kmh: 5.5,
  kcal: 35.5,
  pause_count: 0,
  created_at: '2026-03-10T09:00:00.000Z',
  ...overrides,
})

type Calls = { name: string; args: unknown[] }[]

function stubStore(answers: Partial<WalkingPadStore> = {}) {
  const calls: Calls = []
  const store: WalkingPadStore = {
    upsertSession: (...args) => {
      calls.push({ name: 'upsertSession', args })
      return (answers.upsertSession ?? (async () => ({ created: true })))(...args)
    },
    deleteSession: (...args) => {
      calls.push({ name: 'deleteSession', args })
      return (answers.deleteSession ?? (async () => true))(...args)
    },
    listSessions: (...args) => {
      calls.push({ name: 'listSessions', args })
      return (answers.listSessions ?? (async () => ({ rows: [], total: 0 })))(...args)
    },
    totalsRows: (...args) => {
      calls.push({ name: 'totalsRows', args })
      return (answers.totalsRows ?? (async () => []))(...args)
    },
    sessionsBetween: (...args) => {
      calls.push({ name: 'sessionsBetween', args })
      return (answers.sessionsBetween ?? (async () => []))(...args)
    },
    allSessions: (...args) => {
      calls.push({ name: 'allSessions', args })
      return (answers.allSessions ?? (async () => []))(...args)
    },
    priorAchievements: (...args) => {
      calls.push({ name: 'priorAchievements', args })
      return (answers.priorAchievements ?? (async () => []))(...args)
    },
    insertAchievements: (...args) => {
      calls.push({ name: 'insertAchievements', args })
      return (answers.insertAchievements ?? (async () => {}))(...args)
    },
    listAchievements: (...args) => {
      calls.push({ name: 'listAchievements', args })
      return (answers.listAchievements ?? (async () => []))(...args)
    },
  }
  return {
    store,
    calls,
    called: (name: keyof WalkingPadStore) => calls.filter((c) => c.name === name),
  }
}

function setup(answers: Partial<WalkingPadStore> = {}, now = NOW) {
  const clock = { now }
  const stub = stubStore(answers)
  const deps = fakeDeps({ walkingPad: stub.store, clock: () => clock.now })
  const app = createApp(deps)
  const call = (
    method: string,
    path: string,
    body?: unknown,
    token: string | null = FAKE_API_SECRET,
  ) =>
    app.handle(
      new Request(`http://localhost/walking-pad${path}`, {
        method,
        headers: {
          ...(token === null ? {} : { Authorization: `Bearer ${token}` }),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    )
  return { ...stub, deps, clock, call }
}

// A response body read loosely: each test asserts the keys it pins.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const json = async (res: Response): Promise<Json> => (await res.json()) as Json

const sessionBody = (uuid: string, overrides: Record<string, unknown> = {}) => ({
  uuid,
  started_at: '2026-03-10T08:00:00Z',
  ended_at: '2026-03-10T08:10:00Z',
  duration_s: 600,
  distance_m: 800,
  steps: 1000,
  avg_speed_kmh: 4.8,
  max_speed_kmh: 5.5,
  kcal: 35.5,
  pause_count: 1,
  ...overrides,
})

const liveBody = (overrides: Record<string, unknown> = {}) => ({
  uuid: UUID_A,
  started_at: '2026-03-20T11:59:00Z',
  state: 'active',
  duration_s: 60,
  distance_m: 80,
  steps: 100,
  current_speed_kmh: 4.5,
  avg_speed_kmh: 4.4,
  max_speed_kmh: 5,
  kcal: 3,
  pause_count: 0,
  sample_at: '2026-03-20T11:59:58Z',
  ...overrides,
})

describe('the bearer guard', () => {
  it('answers 401 on every walking-pad route without a token and never reaches the store', async () => {
    const { call, calls } = setup()
    const routes: [string, string, unknown?][] = [
      ['POST', '/sessions', sessionBody(UUID_A)],
      ['DELETE', `/sessions/${UUID_A}`],
      ['GET', '/sessions'],
      ['GET', '/sessions/summary'],
      ['GET', '/sessions/series'],
      ['GET', '/sessions/hour-of-day'],
      ['GET', '/sessions/length-histogram'],
      ['GET', '/sessions/heroes'],
      ['GET', '/achievements'],
      ['POST', '/live', liveBody()],
      ['GET', '/live'],
    ]
    for (const [method, path, body] of routes) {
      expect((await call(method, path, body, null)).status).toBe(401)
      expect((await call(method, path, body, 'wrong')).status).toBe(401)
    }
    expect(calls).toEqual([])
  })
})

describe('POST /walking-pad/sessions', () => {
  it('answers 201 for a new uuid and unlocks first_walk once', async () => {
    const { call, called } = setup({
      upsertSession: async () => ({ created: true }),
      allSessions: async () => [record(UUID_A, '2026-03-10T08:00:00.000Z')],
    })
    const res = await call('POST', '/sessions', sessionBody(UUID_A))
    expect(res.status).toBe(201)
    const body = await json(res)
    expect(body.uuid).toBe(UUID_A)
    expect(body.achievements.map((a: { type: string }) => a.type)).toContain('first_walk')
    expect(called('upsertSession')[0]?.args[0]).toMatchObject({ uuid: UUID_A, pause_count: 1 })
    expect(called('insertAchievements')).toHaveLength(1)
  })

  it('answers 200 when the uuid existed', async () => {
    const { call } = setup({ upsertSession: async () => ({ created: false }) })
    expect((await call('POST', '/sessions', sessionBody(UUID_A))).status).toBe(200)
  })

  it('passes pause_count 0 when the daemon omits it', async () => {
    const { call, called } = setup()
    const { pause_count: _omit, ...body } = sessionBody(UUID_A)
    expect((await call('POST', '/sessions', body)).status).toBe(201)
    expect(called('upsertSession')[0]?.args[0]).toMatchObject({ pause_count: 0 })
  })

  it('stores nothing and unlocks nothing for a session under a minute', async () => {
    const { call, called } = setup({
      allSessions: async () => [record(UUID_A, '2026-03-10T08:00:00.000Z', { duration_s: 30 })],
    })
    const res = await call('POST', '/sessions', sessionBody(UUID_A, { duration_s: 30 }))
    expect((await json(res)).achievements).toEqual([])
    expect(called('insertAchievements')).toEqual([])
  })

  it('answers 422 without touching the store for a bad body', async () => {
    const { call, calls } = setup()
    for (const bad of [
      sessionBody(UUID_A, { started_at: '2026-03-10T08:00:00+01:00' }),
      sessionBody('not-a-uuid'),
      sessionBody(UUID_A, { avg_speed_kmh: 61 }),
      sessionBody(UUID_A, { steps: -1 }),
      sessionBody(UUID_A, { duration_s: 1.5 }),
    ]) {
      expect((await call('POST', '/sessions', bad)).status).toBe(422)
    }
    expect(calls).toEqual([])
  })

  it('drops the live snapshot of the closed session only', async () => {
    const { call } = setup()
    await call('POST', '/live', liveBody())
    await call('POST', '/sessions', sessionBody(UUID_B))
    expect((await json(await call('GET', '/live'))).snapshot.uuid).toBe(UUID_A)
    await call('POST', '/sessions', sessionBody(UUID_A))
    expect(await json(await call('GET', '/live'))).toEqual({ snapshot: null })
  })
})

describe('DELETE /walking-pad/sessions/:uuid', () => {
  it('answers 200 with deleted true or false as the store reports', async () => {
    const { call, called } = setup({ deleteSession: async () => true })
    const hit = await call('DELETE', `/sessions/${UUID_A}`)
    expect(hit.status).toBe(200)
    expect(await json(hit)).toEqual({ uuid: UUID_A, deleted: true })
    expect(called('deleteSession')[0]?.args).toEqual([UUID_A])

    const miss = setup({ deleteSession: async () => false })
    const res = await miss.call('DELETE', `/sessions/${UUID_A}`)
    expect(res.status).toBe(200)
    expect(await json(res)).toEqual({ uuid: UUID_A, deleted: false })
  })

  it('drops the live snapshot of the deleted session', async () => {
    const { call } = setup()
    await call('POST', '/live', liveBody())
    await call('DELETE', `/sessions/${UUID_B}`)
    expect((await json(await call('GET', '/live'))).snapshot.uuid).toBe(UUID_A)
    await call('DELETE', `/sessions/${UUID_A}`)
    expect(await json(await call('GET', '/live'))).toEqual({ snapshot: null })
  })

  it('answers 422 for a uuid that is not a uuid', async () => {
    const { call, calls } = setup()
    expect((await call('DELETE', '/sessions/nope')).status).toBe(422)
    expect(calls).toEqual([])
  })
})

describe('GET /walking-pad/sessions', () => {
  it('asks for page 1, 50 rows, newest first by default and answers { data, total }', async () => {
    const rows = [
      record(UUID_B, '2026-03-12T08:00:00.000Z'),
      record(UUID_A, '2026-03-11T08:00:00.000Z'),
    ]
    const { call, called } = setup({ listSessions: async () => ({ rows, total: 7 }) })
    const res = await call('GET', '/sessions')
    expect(res.status).toBe(200)
    const body = await json(res)
    expect(called('listSessions')[0]?.args[0]).toEqual({ page: 1, limit: 50, order: 'desc' })
    expect(body.total).toBe(7)
    expect(body.data).toEqual(rows)
  })

  it('passes page, limit and order through', async () => {
    const { call, called } = setup()
    await call('GET', '/sessions?page=3&limit=20&order=asc')
    expect(called('listSessions')[0]?.args[0]).toEqual({ page: 3, limit: 20, order: 'asc' })
  })

  it('answers 422 for page 0, limit 201 and an unknown order', async () => {
    const { call, calls } = setup()
    for (const q of ['?page=0', '?limit=201', '?order=sideways']) {
      expect((await call('GET', `/sessions${q}`)).status).toBe(422)
    }
    expect(calls).toEqual([])
  })
})

describe('GET /walking-pad/sessions/summary', () => {
  it('adds the window rows up and rounds distance to metres and kcal to a tenth', async () => {
    const { call } = setup({
      totalsRows: async () => [
        { duration_s: 600, distance_m: 800, steps: 1000, kcal: 35.5 },
        { duration_s: 1200, distance_m: 1500.4, steps: 2000, kcal: 70.04 },
      ],
    })
    expect(await json(await call('GET', '/sessions/summary?window=7d'))).toEqual({
      sessions: 2,
      duration_s: 1800,
      distance_m: 2300,
      steps: 3000,
      kcal: 105.5,
      avg_session_min: 15,
    })
  })

  it('answers zeros and a null mean for an empty window', async () => {
    const { call } = setup()
    expect(await json(await call('GET', '/sessions/summary'))).toEqual({
      sessions: 0,
      duration_s: 0,
      distance_m: 0,
      steps: 0,
      kcal: 0,
      avg_session_min: null,
    })
  })

  it('reads the window from the clock: 7d is 7 x 24 h back from now', async () => {
    const { call, called } = setup()
    await call('GET', '/sessions/summary?window=7d')
    expect(called('totalsRows')[0]?.args).toEqual([new Date('2026-03-13T12:00:00.000Z'), NOW])
  })

  it('takes explicit dates as UTC midnights and answers 422 for a malformed one', async () => {
    const { call, called } = setup()
    await call('GET', '/sessions/summary?from=2026-03-01&to=2026-03-31')
    expect(called('totalsRows')[0]?.args).toEqual([
      new Date('2026-03-01T00:00:00.000Z'),
      new Date('2026-03-31T00:00:00.000Z'),
    ])
    expect((await call('GET', '/sessions/summary?from=2026-3-1')).status).toBe(422)
  })
})

const bucketTotal = (histogram: Json): number =>
  histogram.buckets.reduce((acc: number, x: { sessions: number }) => acc + x.sessions, 0)

describe('GET /walking-pad/sessions/series, hour-of-day, length-histogram', () => {
  const rows = [
    record(UUID_A, '2026-03-10T08:00:00.000Z'),
    record(UUID_B, '2026-03-10T14:30:00.000Z', { duration_s: 3600 }),
  ]
  const window = '?from=2026-03-01&to=2026-03-31'

  it('series answers one point per day, zero-filled, and per Monday week on request', async () => {
    const { call } = setup({ sessionsBetween: async () => rows })
    const days = await json(await call('GET', `/sessions/series${window}`))
    expect(days.bucket).toBe('day')
    expect(days.points.find((p: { date: string }) => p.date === '2026-03-10')).toMatchObject({
      sessions: 2,
      distance_m: 1600,
    })
    expect(days.points.find((p: { date: string }) => p.date === '2026-03-11')).toMatchObject({
      sessions: 0,
      avg_speed_kmh: null,
    })
    const weeks = await json(await call('GET', `/sessions/series${window}&bucket=week`))
    expect(weeks.bucket).toBe('week')
    expect(weeks.points.find((p: { date: string }) => p.date === '2026-03-09').sessions).toBe(2)
  })

  it('hour-of-day spreads each session over the UTC hours it overlaps', async () => {
    const { call } = setup({ sessionsBetween: async () => rows })
    const body = await json(await call('GET', `/sessions/hour-of-day${window}`))
    expect(body.totalSessions).toBe(2)
    expect(body.cells).toHaveLength(7 * 24)
    const cell = (dow: number, hour: number) =>
      body.cells.find((c: { dow: number; hour: number }) => c.dow === dow && c.hour === hour)
    expect(cell(2, 8)).toMatchObject({ sessions: 1, distance_m: 800 })
    expect(cell(2, 14)).toMatchObject({ sessions: 1, distance_m: 400 })
    expect(cell(2, 15)).toMatchObject({ sessions: 1, distance_m: 400 })
  })

  it('length-histogram defaults to duration, takes a metric and rejects an unknown one', async () => {
    const { call } = setup({ sessionsBetween: async () => rows })
    const duration = await json(await call('GET', `/sessions/length-histogram${window}`))
    expect(duration.metric).toBe('duration')
    expect(bucketTotal(duration)).toBe(2)
    const distance = await json(
      await call('GET', `/sessions/length-histogram${window}&metric=distance`),
    )
    expect(distance.metric).toBe('distance')
    expect(distance.buckets[0].bucketWidth).toBe(500)
    expect((await call('GET', `/sessions/length-histogram${window}&metric=speed`)).status).toBe(422)
  })
})

describe('GET /walking-pad/sessions/heroes', () => {
  it('compares the window with the equal-length window before it, over the whole history', async () => {
    const current = [record(UUID_A, '2026-03-18T08:00:00.000Z', { distance_m: 1500 })]
    const prior = [record(UUID_B, '2026-03-10T08:00:00.000Z', { distance_m: 1000 })]
    const { call, called } = setup({
      sessionsBetween: async (from) =>
        (from as Date).getTime() === NOW.getTime() - 7 * 86_400_000 ? current : prior,
      allSessions: async () => [...prior, ...current],
    })
    const body = await json(await call('GET', '/sessions/heroes?window=7d'))
    expect(called('sessionsBetween').map((c) => c.args)).toEqual([
      [new Date('2026-03-13T12:00:00.000Z'), NOW],
      [new Date('2026-03-06T12:00:00.000Z'), new Date('2026-03-13T12:00:00.000Z')],
    ])
    expect(body.volume).toMatchObject({
      direction: 'increasing',
      currentDistanceM: 1500,
      priorDistanceM: 1000,
    })
    expect(body.volume.deltaPct).toBeCloseTo(0.5)
    expect(body.streak.sessionsThisWeek).toBeGreaterThanOrEqual(1)
  })

  it('answers insufficient and no streak when there is nothing', async () => {
    const { call } = setup()
    const body = await json(await call('GET', '/sessions/heroes'))
    expect(body.volume).toMatchObject({ direction: 'insufficient', currentDistanceM: 0 })
    expect(body.pace.currentAvgKmh).toBeNull()
    expect(body.streak).toMatchObject({ currentDays: 0, bestDays: 0, walkedToday: false })
  })
})

const stored = (over: Partial<WalkingPadAchievementRecord>): WalkingPadAchievementRecord => ({
  id: 1,
  type: 'first_walk',
  session_uuid: null,
  value: null,
  title: 'First walk',
  description: 'd',
  confetti: 1,
  unlocked_at: '2026-03-01T10:00:00.000Z',
  ...over,
})

describe('GET /walking-pad/achievements', () => {
  it('maps the confetti flag to a boolean and defaults to 50 rows', async () => {
    const { call, called } = setup({
      listAchievements: async () => [
        stored({ id: 2, type: 'streak_3', confetti: 0, value: 3, session_uuid: UUID_A }),
        stored({ id: 1 }),
      ],
    })
    const body = await json(await call('GET', '/achievements'))
    expect(called('listAchievements')[0]?.args[0]).toEqual({ since: undefined, limit: 50 })
    expect(body.data).toEqual([
      expect.objectContaining({
        id: 2,
        type: 'streak_3',
        confetti: false,
        value: 3,
        session_uuid: UUID_A,
      }),
      expect.objectContaining({
        id: 1,
        type: 'first_walk',
        confetti: true,
        value: null,
        session_uuid: null,
      }),
    ])
  })

  it('passes since and limit through and answers 422 for limit 0', async () => {
    const { call, called } = setup()
    await call('GET', '/achievements?since=2026-03-03T00:00:00.000Z&limit=5')
    expect(called('listAchievements')[0]?.args[0]).toEqual({
      since: '2026-03-03T00:00:00.000Z',
      limit: 5,
    })
    expect((await call('GET', '/achievements?limit=0')).status).toBe(422)
  })
})

describe('/walking-pad/live', () => {
  it('answers a null snapshot envelope while nothing is live', async () => {
    const { call } = setup()
    const res = await call('GET', '/live')
    expect(res.status).toBe(200)
    expect(await json(res)).toEqual({ snapshot: null })
  })

  it('stores a snapshot and reads it back with age_s and received_at', async () => {
    const { call } = setup()
    const post = await call('POST', '/live', liveBody())
    expect(post.status).toBe(200)
    expect(await json(post)).toEqual({ ok: true, cleared: false })
    const { snapshot } = await json(await call('GET', '/live'))
    expect(snapshot).toMatchObject({
      uuid: UUID_A,
      state: 'active',
      steps: 100,
      sample_at: '2026-03-20T11:59:58Z',
      received_at: NOW.toISOString(),
      age_s: 2,
    })
  })

  it('overwrites the previous snapshot', async () => {
    const { call } = setup()
    await call('POST', '/live', liveBody())
    await call('POST', '/live', liveBody({ uuid: UUID_B, steps: 200 }))
    const { snapshot } = await json(await call('GET', '/live'))
    expect([snapshot.uuid, snapshot.steps]).toEqual([UUID_B, 200])
  })

  it('clears on state ended', async () => {
    const { call } = setup()
    await call('POST', '/live', liveBody())
    expect(await json(await call('POST', '/live', liveBody({ state: 'ended' })))).toEqual({
      ok: true,
      cleared: true,
    })
    expect(await json(await call('GET', '/live'))).toEqual({ snapshot: null })
  })

  it('treats a snapshot older than 15 s as absent, 15 s exactly as live', async () => {
    const { call, clock } = setup()
    await call('POST', '/live', liveBody({ sample_at: '2026-03-20T11:59:45Z' }))
    expect((await json(await call('GET', '/live'))).snapshot.age_s).toBe(15)
    clock.now = new Date(NOW.getTime() + 1000)
    expect(await json(await call('GET', '/live'))).toEqual({ snapshot: null })
    clock.now = NOW
    expect(await json(await call('GET', '/live'))).toEqual({ snapshot: null })
  })

  it('answers 422 for a speed above 60 or a bad state', async () => {
    const { call } = setup()
    expect((await call('POST', '/live', liveBody({ current_speed_kmh: 61 }))).status).toBe(422)
    expect((await call('POST', '/live', liveBody({ state: 'running' }))).status).toBe(422)
    expect((await call('POST', '/live', liveBody({ sample_at: 'yesterday' }))).status).toBe(422)
  })
})
