import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { createApp } from '../app.js'
import { createDb, runMigrations } from '../db/index.js'
import { walkingPadAchievements, walkingPadSessions } from '../db/schema.js'
import { createWalkingPadStore } from '../lib/walking-pad-store.js'
import { FAKE_API_SECRET, fakeDeps } from '../ports/fakes.js'

// The run's own Postgres (scripts/test.sh); the real session store, the clock of the machine.
const url = Bun.env['DATABASE_URL'] ?? ''
const { client, db } = createDb(url)
const app = createApp(
  fakeDeps({ db, walkingPad: createWalkingPadStore(db), clock: () => new Date() }),
)

beforeAll(async () => {
  await runMigrations(url)
})
afterAll(() => client.end({ timeout: 3 }))

const clean = async () => {
  await db.delete(walkingPadAchievements)
  await db.delete(walkingPadSessions)
}
beforeEach(clean)
afterEach(clean)

const UUID_A = '11111111-1111-4111-8111-111111111111'
const UUID_B = '22222222-2222-4222-8222-222222222222'
const UUID_C = '33333333-3333-4333-8333-333333333333'

const session = (uuid: string, startedAt: string, overrides: Record<string, unknown> = {}) => ({
  uuid,
  started_at: startedAt,
  ended_at: startedAt.replace(
    /T(\d\d):/,
    (_, h: string) => `T${String(Number(h) + 1).padStart(2, '0')}:`,
  ),
  duration_s: 600,
  distance_m: 800,
  steps: 1000,
  avg_speed_kmh: 4.8,
  max_speed_kmh: 5.5,
  kcal: 35.5,
  pause_count: 1,
  ...overrides,
})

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

// A response body read loosely: each test asserts the keys it pins.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const json = async (res: Response): Promise<Json> => (await res.json()) as Json

const WINDOW = '?from=2026-03-01&to=2026-03-31'

describe('POST /walking-pad/sessions', () => {
  it('answers 201 for a first insert and 200 with the row overwritten for the same uuid', async () => {
    const first = await call('POST', '/sessions', session(UUID_A, '2026-03-10T08:00:00Z'))
    expect(first.status).toBe(201)
    const firstBody = await json(first)
    expect(firstBody.uuid).toBe(UUID_A)
    expect(firstBody.achievements.map((a: { type: string }) => a.type)).toContain('first_walk')

    const second = await call(
      'POST',
      '/sessions',
      session(UUID_A, '2026-03-10T08:00:00Z', { distance_m: 900, steps: 1200 }),
    )
    expect(second.status).toBe(200)
    expect((await json(second)).uuid).toBe(UUID_A)

    const list = await json(await call('GET', '/sessions'))
    expect(list.total).toBe(1)
    expect(list.data[0].distance_m).toBe(900)
    expect(list.data[0].steps).toBe(1200)
  })

  it('defaults pause_count to 0', async () => {
    const { pause_count: _omit, ...body } = session(UUID_A, '2026-03-10T08:00:00Z')
    expect((await call('POST', '/sessions', body)).status).toBe(201)
    const list = await json(await call('GET', '/sessions'))
    expect(list.data[0].pause_count).toBe(0)
  })

  it('persists the achievements it returns, once', async () => {
    await call('POST', '/sessions', session(UUID_A, '2026-03-10T08:00:00Z'))
    const stored = await json(await call('GET', '/achievements'))
    expect(stored.data.map((a: { type: string }) => a.type)).toContain('first_walk')
    const unlocked = stored.data.length

    await call('POST', '/sessions', session(UUID_A, '2026-03-10T08:00:00Z'))
    expect((await json(await call('GET', '/achievements'))).data.length).toBe(unlocked)
  })

  it('answers 422 for a timestamp without Z, a bad uuid, a speed above 60 or a negative count', async () => {
    const base = session(UUID_A, '2026-03-10T08:00:00Z')
    for (const bad of [
      { ...base, started_at: '2026-03-10T08:00:00+01:00' },
      { ...base, uuid: 'not-a-uuid' },
      { ...base, avg_speed_kmh: 61 },
      { ...base, steps: -1 },
      { ...base, duration_s: 1.5 },
    ]) {
      expect((await call('POST', '/sessions', bad)).status).toBe(422)
    }
    expect((await json(await call('GET', '/sessions'))).total).toBe(0)
  })

  it('answers 401 without a bearer', async () => {
    const res = await call('POST', '/sessions', session(UUID_A, '2026-03-10T08:00:00Z'), null)
    expect(res.status).toBe(401)
  })
})

describe('DELETE /walking-pad/sessions/:uuid', () => {
  it('removes the row and answers deleted true, then deleted false with 200', async () => {
    await call('POST', '/sessions', session(UUID_A, '2026-03-10T08:00:00Z'))
    const first = await call('DELETE', `/sessions/${UUID_A}`)
    expect(first.status).toBe(200)
    expect(await json(first)).toEqual({ uuid: UUID_A, deleted: true })
    expect((await json(await call('GET', '/sessions'))).total).toBe(0)

    const again = await call('DELETE', `/sessions/${UUID_A}`)
    expect(again.status).toBe(200)
    expect(await json(again)).toEqual({ uuid: UUID_A, deleted: false })
  })

  it('keeps the achievements the deleted session unlocked', async () => {
    await call('POST', '/sessions', session(UUID_A, '2026-03-10T08:00:00Z'))
    await call('DELETE', `/sessions/${UUID_A}`)
    const stored = await json(await call('GET', '/achievements'))
    expect(stored.data.map((a: { type: string }) => a.type)).toContain('first_walk')
  })

  it('answers 422 for a uuid that is not a uuid', async () => {
    expect((await call('DELETE', '/sessions/nope')).status).toBe(422)
  })
})

describe('GET /walking-pad/sessions', () => {
  beforeEach(async () => {
    await call('POST', '/sessions', session(UUID_A, '2026-03-10T08:00:00Z'))
    await call('POST', '/sessions', session(UUID_B, '2026-03-11T08:00:00Z'))
    await call('POST', '/sessions', session(UUID_C, '2026-03-12T08:00:00Z'))
  })

  it('answers { data, total } newest first by default, each row with every column', async () => {
    const body = await json(await call('GET', '/sessions'))
    expect(body.total).toBe(3)
    expect(body.data.map((r: { uuid: string }) => r.uuid)).toEqual([UUID_C, UUID_B, UUID_A])
    expect(Object.keys(body.data[0]).toSorted()).toEqual(
      [
        'avg_speed_kmh',
        'created_at',
        'distance_m',
        'duration_s',
        'ended_at',
        'kcal',
        'max_speed_kmh',
        'pause_count',
        'started_at',
        'steps',
        'uuid',
      ].toSorted(),
    )
    expect(typeof body.data[0].created_at).toBe('string')
    expect(body.data[0].kcal).toBe(35.5)
  })

  it('answers the reconcile page byte-for-byte: every column of the newest row, created_at aside', async () => {
    const body = await json(await call('GET', '/sessions?limit=1'))
    const { created_at, ...row } = body.data[0]
    expect(typeof created_at).toBe('string')
    expect({ ...body, data: [row] }).toEqual({
      total: 3,
      data: [
        {
          uuid: UUID_C,
          started_at: '2026-03-12 08:00:00+00',
          ended_at: '2026-03-12 09:00:00+00',
          duration_s: 600,
          distance_m: 800,
          steps: 1000,
          avg_speed_kmh: 4.8,
          max_speed_kmh: 5.5,
          kcal: 35.5,
          pause_count: 1,
        },
      ],
    })
  })

  it('orders ascending on request', async () => {
    const body = await json(await call('GET', '/sessions?order=asc'))
    expect(body.data.map((r: { uuid: string }) => r.uuid)).toEqual([UUID_A, UUID_B, UUID_C])
  })

  it('pages with page and limit and keeps total at the full count', async () => {
    const page1 = await json(await call('GET', '/sessions?limit=2&page=1'))
    const page2 = await json(await call('GET', '/sessions?limit=2&page=2'))
    const page3 = await json(await call('GET', '/sessions?limit=2&page=3'))
    expect(page1.data.map((r: { uuid: string }) => r.uuid)).toEqual([UUID_C, UUID_B])
    expect(page2.data.map((r: { uuid: string }) => r.uuid)).toEqual([UUID_A])
    expect(page3.data).toEqual([])
    expect([page1.total, page2.total, page3.total]).toEqual([3, 3, 3])
  })

  it('answers 422 for page 0, limit 201 and an unknown order', async () => {
    for (const q of ['?page=0', '?limit=201', '?order=sideways']) {
      expect((await call('GET', `/sessions${q}`)).status).toBe(422)
    }
  })
})

describe('GET /walking-pad/sessions/summary', () => {
  it('sums the sessions that started inside the window', async () => {
    await call('POST', '/sessions', session(UUID_A, '2026-03-10T08:00:00Z'))
    await call(
      'POST',
      '/sessions',
      session(UUID_B, '2026-03-11T08:00:00Z', {
        duration_s: 1200,
        distance_m: 1500.4,
        steps: 2000,
        kcal: 70.04,
      }),
    )
    await call('POST', '/sessions', session(UUID_C, '2026-04-02T08:00:00Z'))

    const body = await json(await call('GET', `/sessions/summary${WINDOW}`))
    expect(body).toEqual({
      sessions: 2,
      duration_s: 1800,
      distance_m: 2300,
      steps: 3000,
      kcal: 105.5,
      avg_session_min: 15,
    })
  })

  it('answers zeros and a null mean for an empty window', async () => {
    const body = await json(await call('GET', `/sessions/summary${WINDOW}`))
    expect(body).toEqual({
      sessions: 0,
      duration_s: 0,
      distance_m: 0,
      steps: 0,
      kcal: 0,
      avg_session_min: null,
    })
  })

  it('answers 422 for a malformed date', async () => {
    expect((await call('GET', '/sessions/summary?from=2026-3-1')).status).toBe(422)
  })
})

describe('GET /walking-pad/sessions/series, hour-of-day, length-histogram', () => {
  beforeEach(async () => {
    await call('POST', '/sessions', session(UUID_A, '2026-03-10T08:00:00Z'))
    await call('POST', '/sessions', session(UUID_B, '2026-03-10T14:30:00Z', { duration_s: 3600 }))
  })

  it('series answers one point per day of the window, zero-filled', async () => {
    const body = await json(await call('GET', `/sessions/series${WINDOW}`))
    expect(body.bucket).toBe('day')
    const day = body.points.find((p: { date: string }) => p.date === '2026-03-10')
    expect(day.sessions).toBe(2)
    expect(day.distance_m).toBe(1600)
    const empty = body.points.find((p: { date: string }) => p.date === '2026-03-11')
    expect(empty.sessions).toBe(0)
    expect(empty.avg_speed_kmh).toBeNull()
  })

  it('series buckets by Monday week-start on request', async () => {
    const body = await json(await call('GET', `/sessions/series${WINDOW}&bucket=week`))
    expect(body.bucket).toBe('week')
    const week = body.points.find((p: { date: string }) => p.date === '2026-03-09')
    expect(week.sessions).toBe(2)
  })

  it('hour-of-day counts unique sessions and spreads each over the hours it overlaps', async () => {
    const body = await json(await call('GET', `/sessions/hour-of-day${WINDOW}`))
    expect(body.totalSessions).toBe(2)
    expect(body.cells.length).toBe(7 * 24)
    // 2026-03-10 is a Tuesday (dow 2); the 08:00 session lasts 10 min, the 14:30 one 60 min.
    const cell = (dow: number, hour: number) =>
      body.cells.find((c: { dow: number; hour: number }) => c.dow === dow && c.hour === hour)
    expect(cell(2, 8)).toMatchObject({ sessions: 1, distance_m: 800 })
    expect(cell(2, 14)).toMatchObject({ sessions: 1, distance_m: 400 })
    expect(cell(2, 15)).toMatchObject({ sessions: 1, distance_m: 400 })
    expect(cell(3, 8).sessions).toBe(0)
  })

  it('length-histogram defaults to duration and takes a metric', async () => {
    const duration = await json(await call('GET', `/sessions/length-histogram${WINDOW}`))
    expect(duration.metric).toBe('duration')
    expect(
      duration.buckets.reduce((acc: number, x: { sessions: number }) => acc + x.sessions, 0),
    ).toBe(2)

    const distance = await json(
      await call('GET', `/sessions/length-histogram${WINDOW}&metric=distance`),
    )
    expect(distance.metric).toBe('distance')
    expect(distance.buckets[0].bucketWidth).toBe(500)
    expect((await call('GET', `/sessions/length-histogram${WINDOW}&metric=speed`)).status).toBe(422)
  })
})

describe('GET /walking-pad/sessions/heroes', () => {
  it('answers the volume, pace and streak cards', async () => {
    await call('POST', '/sessions', session(UUID_A, '2026-03-10T08:00:00Z'))
    const body = await json(await call('GET', `/sessions/heroes${WINDOW}`))
    expect(Object.keys(body).toSorted()).toEqual(['pace', 'streak', 'volume'])
    expect(body.volume.currentDistanceM).toBe(800)
    expect(body.volume.priorDistanceM).toBe(0)
    expect(body.volume.direction).toBe('increasing')
    expect(body.volume.deltaPct).toBeNull()
    expect(body.pace.currentAvgKmh).toBe(4.8)
    expect(typeof body.streak.walkedToday).toBe('boolean')
  })

  it('answers insufficient and zero streak on an empty table', async () => {
    const body = await json(await call('GET', `/sessions/heroes${WINDOW}`))
    expect(body.volume.currentDistanceM).toBe(0)
    expect(body.pace.currentAvgKmh).toBeNull()
    expect(body.streak.bestDays).toBe(0)
  })
})

describe('GET /walking-pad/achievements', () => {
  it('lists newest first, filters by since and honours limit', async () => {
    await db.insert(walkingPadAchievements).values([
      {
        type: 'first_walk',
        title: 'old',
        description: 'd',
        confetti: 1,
        unlocked_at: '2026-03-01T10:00:00.000Z',
      },
      {
        type: 'streak_3',
        title: 'new',
        description: 'd',
        confetti: 0,
        unlocked_at: '2026-03-05T10:00:00.000Z',
        value: 3,
        session_uuid: UUID_A,
      },
    ])
    const all = await json(await call('GET', '/achievements'))
    expect(all.data.map((a: { title: string }) => a.title)).toEqual(['new', 'old'])
    expect(all.data[0]).toMatchObject({
      type: 'streak_3',
      confetti: false,
      value: 3,
      session_uuid: UUID_A,
    })
    expect(all.data[1]).toMatchObject({
      type: 'first_walk',
      confetti: true,
      value: null,
      session_uuid: null,
    })
    expect(typeof all.data[0].id).toBe('number')

    const since = await json(await call('GET', '/achievements?since=2026-03-03T00:00:00.000Z'))
    expect(since.data.map((a: { title: string }) => a.title)).toEqual(['new'])
    const limited = await json(await call('GET', '/achievements?limit=1'))
    expect(limited.data.length).toBe(1)
    expect((await call('GET', '/achievements?limit=0')).status).toBe(422)
  })
})

const live = (overrides: Record<string, unknown> = {}) => ({
  uuid: UUID_A,
  started_at: new Date(Date.now() - 60_000).toISOString(),
  state: 'active',
  duration_s: 60,
  distance_m: 80,
  steps: 100,
  current_speed_kmh: 4.5,
  avg_speed_kmh: 4.4,
  max_speed_kmh: 5,
  kcal: 3,
  pause_count: 0,
  sample_at: new Date().toISOString(),
  ...overrides,
})

describe('/walking-pad/live', () => {
  it('answers a null snapshot envelope while nothing is live', async () => {
    const res = await call('GET', '/live')
    expect(res.status).toBe(200)
    expect(await json(res)).toEqual({ snapshot: null })
  })

  it('stores a snapshot and reads it back with age_s and received_at', async () => {
    const post = await call('POST', '/live', live())
    expect(post.status).toBe(200)
    expect(await json(post)).toEqual({ ok: true, cleared: false })
    const { snapshot } = await json(await call('GET', '/live'))
    expect(snapshot.uuid).toBe(UUID_A)
    expect(snapshot.state).toBe('active')
    expect(snapshot.steps).toBe(100)
    expect(snapshot.age_s).toBeLessThanOrEqual(1)
    expect(typeof snapshot.received_at).toBe('string')
  })

  it('overwrites the previous snapshot', async () => {
    await call('POST', '/live', live())
    await call('POST', '/live', live({ uuid: UUID_B, steps: 200 }))
    const { snapshot } = await json(await call('GET', '/live'))
    expect([snapshot.uuid, snapshot.steps]).toEqual([UUID_B, 200])
  })

  it('clears on state ended', async () => {
    await call('POST', '/live', live())
    const ended = await call('POST', '/live', live({ state: 'ended' }))
    expect(await json(ended)).toEqual({ ok: true, cleared: true })
    expect(await json(await call('GET', '/live'))).toEqual({ snapshot: null })
  })

  it('treats a snapshot older than 15 s as absent', async () => {
    await call('POST', '/live', live({ sample_at: new Date(Date.now() - 20_000).toISOString() }))
    expect(await json(await call('GET', '/live'))).toEqual({ snapshot: null })
  })

  it('is cleared when its session is posted closed, but not when another one is', async () => {
    await call('POST', '/live', live())
    await call('POST', '/sessions', session(UUID_B, '2026-03-10T08:00:00Z'))
    expect((await json(await call('GET', '/live'))).snapshot.uuid).toBe(UUID_A)
    await call('POST', '/sessions', session(UUID_A, '2026-03-10T09:00:00Z'))
    expect(await json(await call('GET', '/live'))).toEqual({ snapshot: null })
  })

  it('is cleared when its session is deleted', async () => {
    await call('POST', '/live', live())
    await call('DELETE', `/sessions/${UUID_A}`)
    expect(await json(await call('GET', '/live'))).toEqual({ snapshot: null })
  })

  it('answers 422 for a speed above 60 and 401 without a bearer', async () => {
    expect((await call('POST', '/live', live({ current_speed_kmh: 61 }))).status).toBe(422)
    expect((await call('GET', '/live', undefined, null)).status).toBe(401)
  })
})
