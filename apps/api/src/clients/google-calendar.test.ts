import { describe, expect, test } from 'bun:test'
import type { tracedFetch } from '../lib/traced-fetch.js'
import { GoogleReauthRequired } from '../ports/productivity.js'
import { consentUrl, createGoogleCalendar } from './google-calendar.js'

const config = {
  MAIL_CORE_URL: 'http://core.example:7742/',
  MAIL_CORE_TOKEN: 'core-token',
  MAIL_CORE_REDIRECT_URL: 'https://mail.example/oauth/google/callback',
}

const coreEvent = {
  id: 'e1',
  calendarId: 'c1',
  calendarName: 'Privat',
  title: 'Dentist',
  description: null,
  location: 'Main St',
  start: '2026-12-03T09:00:00+01:00',
  end: '2026-12-03T10:00:00+01:00',
  allDay: false,
  status: 'confirmed',
  recurring: false,
  htmlLink: 'https://calendar.example/e1',
}

function setup(answer: () => Response) {
  const requests: Array<{ url: URL; authorization: string | null }> = []
  const fetchFn = (async (input: unknown, init?: RequestInit) => {
    requests.push({
      url: new URL(String(input)),
      authorization: new Headers(init?.headers).get('authorization'),
    })
    return answer()
  }) as typeof tracedFetch
  return { requests, calendar: createGoogleCalendar({ config, fetchFn }) }
}

const reauth = () =>
  Response.json({ type: 'reauth_required', title: 'Conflict', status: 409 }, { status: 409 })

describe('google calendar through the mail core', () => {
  test('asks the core for [from, from + days) with the Argo bearer and maps the events', async () => {
    const { requests, calendar } = setup(() =>
      Response.json({
        untrusted: true,
        events: [
          coreEvent,
          {
            ...coreEvent,
            id: 'e2',
            start: '2026-12-03',
            end: '2026-12-04',
            allDay: true,
            title: '',
            status: 'cancelled',
            location: null,
            htmlLink: null,
          },
        ],
      }),
    )
    const events = await calendar.listEvents(7, new Date('2026-12-01T00:00:00Z'))
    const request = requests[0]!
    expect(request.url.origin + request.url.pathname).toBe(
      'http://core.example:7742/api/calendar/events',
    )
    expect(request.url.searchParams.get('from')).toBe('2026-12-01T00:00:00.000Z')
    expect(request.url.searchParams.get('to')).toBe('2026-12-08T00:00:00.000Z')
    expect(request.authorization).toBe('Bearer core-token')
    expect(events).toEqual([
      {
        id: 'e1',
        title: 'Dentist',
        start: coreEvent.start,
        end: coreEvent.end,
        isAllDay: false,
        isCancelled: false,
        location: 'Main St',
        attendees: [],
        calendarName: 'Privat',
        webLink: 'https://calendar.example/e1',
      },
      {
        id: 'e2',
        title: '(no title)',
        start: '2026-12-03',
        end: '2026-12-04',
        isAllDay: true,
        isCancelled: true,
        attendees: [],
        calendarName: 'Privat',
      },
    ])
  })

  test('caps the window at the 366 days the core allows', async () => {
    const { requests, calendar } = setup(() => Response.json({ events: [] }))
    await calendar.listEvents(900, new Date('2026-01-01T00:00:00Z'))
    const url = requests[0]!.url
    const span = Date.parse(url.searchParams.get('to')!) - Date.parse(url.searchParams.get('from')!)
    expect(span).toBe(366 * 86_400_000)
  })

  test('reads the core 409 reauth_required as a new consent at the core', async () => {
    const { calendar } = setup(reauth)
    const error = await calendar.listEvents().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(GoogleReauthRequired)
    expect((error as GoogleReauthRequired).reauthUrl).toBe('https://mail.example/oauth/google/init')
  })

  test('any other failure is a plain error: a rejected key, a 5xx, a body it cannot read', async () => {
    for (const answer of [
      () => new Response('no', { status: 401 }),
      () => Response.json({ type: 'provider_error' }, { status: 502 }),
      () => Response.json({ type: 'other' }, { status: 409 }),
      () => Response.json({ nothing: true }),
    ]) {
      const error = await setup(answer)
        .calendar.listEvents()
        .catch((e: unknown) => e)
      expect(error).toBeInstanceOf(Error)
      expect(error).not.toBeInstanceOf(GoogleReauthRequired)
    }
  })

  test('is not configured without the core token', async () => {
    const calendar = createGoogleCalendar({ config: { ...config, MAIL_CORE_TOKEN: '' } })
    await expect(calendar.listEvents()).rejects.toThrow('mail core not configured')
  })
})

describe('consentUrl', () => {
  test('is the init page on the origin of the core callback', () => {
    expect(consentUrl('https://mail.example/oauth/google/callback')).toBe(
      'https://mail.example/oauth/google/init',
    )
    expect(consentUrl('not a url')).toBeUndefined()
  })
})
