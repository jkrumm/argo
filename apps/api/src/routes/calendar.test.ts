import { describe, it, expect } from 'bun:test'
import { createApp } from '../app.js'
import { GoogleReauthRequired } from '../ports/productivity.js'
import { FAKE_API_SECRET, fakeDeps, fakeGoogleCalendar } from '../ports/fakes.js'

const app = createApp(fakeDeps())
const AUTH = { Authorization: `Bearer ${FAKE_API_SECRET}` }
const get = (query: string, headers: Record<string, string> = AUTH) =>
  app.handle(new Request(`http://localhost/calendar${query}`, { headers }))

describe('GET /calendar', () => {
  it('rejects a missing bearer with 401', async () => {
    expect((await get('', {})).status).toBe(401)
  })

  it('rejects a malformed from with 422', async () => {
    expect((await get('?from=yesterday')).status).toBe(422)
    expect((await get('?from=2026-13-45')).status).toBe(422)
    expect((await get('?from=2026-10-12Tnope')).status).toBe(422)
  })

  it('rejects a date that rolls over and a datetime without an offset', async () => {
    expect((await get('?from=2026-02-31')).status).toBe(422)
    expect((await get('?from=2026-10-12T00:00:00')).status).toBe(422)
    expect((await get('?from=2026-10-12T25:00:00Z')).status).toBe(422)
  })

  it('accepts an explicit offset', async () => {
    expect((await get('?from=2026-10-12T00:00:00%2B02:00')).status).not.toBe(422)
  })

  it('accepts an ISO date and an ISO datetime (validation passes; upstream decides the rest)', async () => {
    expect((await get('?from=2026-10-12')).status).not.toBe(422)
    expect((await get('?from=2026-10-12T00:00:00.000Z&days=7')).status).not.toBe(422)
  })

  it('documents from in the OpenAPI spec', async () => {
    const res = await app.handle(new Request('http://localhost/openapi/json', { headers: AUTH }))
    const spec = (await res.json()) as {
      paths: Record<string, { get?: { parameters?: Array<{ name: string }> } }>
    }
    const names = (spec.paths['/calendar']?.get?.parameters ?? []).map((p) => p.name)
    expect(names).toContain('from')
  })
})

describe('GET /calendar answers', () => {
  it('hands days and from to the port and answers its events', async () => {
    const googleCalendar = fakeGoogleCalendar({
      listEvents: async () => [
        {
          id: 'g1',
          title: 'Dentist',
          start: '2026-10-12',
          end: '2026-10-13',
          isAllDay: true,
          isCancelled: false,
          attendees: [],
          calendarName: 'Personal',
        },
      ],
    })
    const res = await createApp(fakeDeps({ googleCalendar })).handle(
      new Request('http://localhost/calendar?days=7&from=2026-10-12', { headers: AUTH }),
    )
    expect(res.status).toBe(200)
    expect(((await res.json()) as Array<{ id: string }>).map((e) => e.id)).toEqual(['g1'])
  })

  it('reads days as a number and from as a date', async () => {
    const googleCalendar = fakeGoogleCalendar()
    await createApp(fakeDeps({ googleCalendar })).handle(
      new Request('http://localhost/calendar?days=7&from=2026-10-12', { headers: AUTH }),
    )
    expect(googleCalendar.calls).toEqual([['listEvents', 7, new Date('2026-10-12T00:00:00Z')]])
  })
})

describe('GET /calendar when the mail core cannot read Google', () => {
  const failing = (error: Error) =>
    createApp(
      fakeDeps({
        googleCalendar: fakeGoogleCalendar({
          listEvents: async () => {
            throw error
          },
        }),
      }),
    ).handle(new Request('http://localhost/calendar', { headers: AUTH }))

  it('answers a typed 401 with the core consent link when the grant is gone', async () => {
    const res = await failing(
      new GoogleReauthRequired('consent expired', 'https://mail.example/oauth/google/init'),
    )
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({
      error: 'reauth_required',
      provider: 'google',
      reauthUrl: 'https://mail.example/oauth/google/init',
    })
  })

  it('leaves the link out when the core address is not known', async () => {
    const res = await failing(new GoogleReauthRequired('consent expired'))
    expect(await res.json()).toEqual({ error: 'reauth_required', provider: 'google' })
  })

  it('keeps 503 for any other upstream failure', async () => {
    const res = await failing(new Error('mail core unreachable'))
    expect(res.status).toBe(503)
    expect(await res.text()).toBe('mail core unreachable')
  })
})

describe('calendar event schema', () => {
  it('documents isCancelled on both event responses', async () => {
    const res = await app.handle(new Request('http://localhost/openapi/json', { headers: AUTH }))
    const spec = (await res.json()) as {
      paths: Record<string, { get?: { responses?: Record<string, unknown> } }>
    }
    for (const path of ['/calendar', '/m365/calendar/upcoming']) {
      expect(JSON.stringify(spec.paths[path]?.get?.responses)).toContain('isCancelled')
    }
  })
})
