import { z } from 'zod'
import type { Config } from '../env.js'
import { tracedFetch } from '../lib/traced-fetch.js'
import { GoogleReauthRequired, type GoogleCalendar } from '../ports/productivity.js'

export interface CalendarEventItem {
  id: string
  title: string
  start: string
  end: string
  isAllDay: boolean
  isCancelled: boolean
  location?: string
  organizer?: { name: string; email: string }
  attendees: Array<{ name: string; email: string; status: string }>
  calendarName: string
  videoLink?: string
  webLink?: string
}

/**
 * Google Calendar through the mail core (repo ~/SourceRoot/email-gateway, apps/mail-core README §Calendar):
 * the core holds the one Google grant and answers `GET /api/calendar/events`. Argo holds no Google credential,
 * only the core's bearer for this caller.
 */

const CoreEventSchema = z.object({
  id: z.string(),
  calendarName: z.string(),
  title: z.string(),
  location: z.string().nullable(),
  start: z.string(),
  end: z.string(),
  allDay: z.boolean(),
  status: z.string(),
  htmlLink: z.string().nullable(),
})

const EventsSchema = z.object({ events: z.array(CoreEventSchema) })

const ProblemSchema = z.object({ type: z.string() })

const DAY_MS = 86_400_000
/** The core refuses a range over 366 days. */
const MAX_DAYS = 366
const EVENT_LIMIT = 2000
const TIMEOUT_MS = 15_000

export type GoogleCalendarConfig = Pick<
  Config,
  'MAIL_CORE_URL' | 'MAIL_CORE_TOKEN' | 'MAIL_CORE_REDIRECT_URL'
>

/** The consent link of the core: its callback's origin (the redirect URL the Google client holds) plus the init path. */
export function consentUrl(redirectUrl: string): string | undefined {
  try {
    return new URL('/oauth/google/init', redirectUrl).toString()
  } catch {
    return undefined
  }
}

/** The `GoogleCalendar` port over the mail core's calendar route. */
export function createGoogleCalendar({
  config,
  fetchFn = tracedFetch,
}: {
  config: GoogleCalendarConfig
  fetchFn?: typeof tracedFetch
}): GoogleCalendar {
  const base = config.MAIL_CORE_URL.replace(/\/+$/, '')
  const reauthUrl = config.MAIL_CORE_REDIRECT_URL
    ? consentUrl(config.MAIL_CORE_REDIRECT_URL)
    : undefined

  return {
    async listEvents(days = 30, from = new Date()) {
      if (!base || !config.MAIL_CORE_TOKEN) throw new Error('mail core not configured')
      const span = Math.min(Math.max(days, 1), MAX_DAYS)
      const query = new URLSearchParams({
        from: from.toISOString(),
        to: new Date(from.getTime() + span * DAY_MS).toISOString(),
        limit: String(EVENT_LIMIT),
      })
      let res: Response
      try {
        res = await fetchFn(
          `${base}/api/calendar/events?${query.toString()}`,
          { headers: { Authorization: `Bearer ${config.MAIL_CORE_TOKEN}` }, redirect: 'error' },
          { timeoutMs: TIMEOUT_MS },
        )
      } catch {
        throw new Error('mail core unreachable')
      }
      if (res.status === 409) {
        const problem = ProblemSchema.safeParse(await res.json().catch(() => undefined))
        if (problem.success && problem.data.type === 'reauth_required') {
          throw new GoogleReauthRequired('Google consent expired at the mail core', reauthUrl)
        }
      }
      if (res.status === 401 || res.status === 403) throw new Error('mail core rejected the key')
      if (!res.ok) throw new Error(`mail core answered ${res.status}`)
      const parsed = EventsSchema.safeParse(await res.json().catch(() => undefined))
      if (!parsed.success) throw new Error('mail core answered an unexpected body')
      return parsed.data.events.map((event): CalendarEventItem => ({
        id: event.id,
        title: event.title || '(no title)',
        start: event.start,
        end: event.end,
        isAllDay: event.allDay,
        isCancelled: event.status === 'cancelled',
        ...(event.location ? { location: event.location } : {}),
        attendees: [],
        calendarName: event.calendarName,
        ...(event.htmlLink ? { webLink: event.htmlLink } : {}),
      }))
    },
  }
}
