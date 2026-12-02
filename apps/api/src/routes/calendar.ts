import { Elysia } from 'elysia'
import { z } from 'zod'
import { listCalendar } from '../app/calendar.js'
import type { AppDeps } from '../ports/deps.js'

const AttendeeSchema = z.object({
  name: z.string(),
  email: z.string(),
  status: z.string().describe('accepted | declined | tentative | needsAction | unknown'),
})

const CalendarEventSchema = z.object({
  id: z.string(),
  title: z.string(),
  start: z.string().describe('ISO timestamp or YYYY-MM-DD for all-day'),
  end: z.string().describe('ISO timestamp or YYYY-MM-DD for all-day'),
  isAllDay: z.boolean(),
  isCancelled: z
    .boolean()
    .describe(
      'True when Google marks the event status cancelled (deleted events are not requested)',
    ),
  location: z.string().optional(),
  organizer: z.object({ name: z.string(), email: z.string() }).optional(),
  attendees: z.array(AttendeeSchema),
  calendarName: z.string().describe('Source calendar name'),
  videoLink: z.string().describe('Conference link (M365: the Teams join URL)').optional(),
  webLink: z.string().describe('The event in Google Calendar').optional(),
})

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/
const ISO_DATETIME = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/

/** `2026-02-31` parses (to Mar 3) in `Date`; a real calendar date survives the round trip. */
function isRealDate(day: string): boolean {
  const parsed = new Date(`${day}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day
}

/**
 * `from` for the calendar routes: a real calendar date (`YYYY-MM-DD`, read as UTC midnight) or an
 * ISO datetime with an explicit `Z` / `±hh:mm` offset (an offset-less one would be read in the
 * server's zone). Absent means "now", the original behaviour.
 */
export const CalendarFromSchema = z
  .string()
  .refine((value) => {
    if (ISO_DATE.test(value)) return isRealDate(value)
    const match = ISO_DATETIME.exec(value)
    return match !== null && isRealDate(match[1] ?? '') && !Number.isNaN(Date.parse(value))
  }, 'from must be a real ISO date (YYYY-MM-DD) or an ISO datetime with a Z or ±hh:mm offset')
  .describe(
    'Window start: ISO date (YYYY-MM-DD, UTC midnight) or ISO datetime with an explicit Z or ±hh:mm offset. Default: now. `days` counts from here, so past events are reachable.',
  )

const ReauthRequiredSchema = z.object({
  error: z.literal('reauth_required'),
  provider: z.literal('google'),
  reauthUrl: z
    .string()
    .describe("The mail core's consent link; a person opens it in a browser")
    .optional(),
})

export function createCalendarRoutes({ googleCalendar }: Pick<AppDeps, 'googleCalendar'>) {
  return new Elysia({ prefix: '/calendar' }).get(
    '',
    async ({ query, status }) => {
      const outcome = await listCalendar(googleCalendar, query)
      if (outcome.ok) return outcome.events
      if (outcome.reason === 'reauth_required') {
        return status(401, {
          error: 'reauth_required' as const,
          provider: 'google' as const,
          ...(outcome.reauthUrl ? { reauthUrl: outcome.reauthUrl } : {}),
        })
      }
      return status(503, outcome.message)
    },
    {
      query: z.object({
        days: z
          .string()
          .describe('Days window from `from` (default: 30; from defaults to now)')
          .optional(),
        from: CalendarFromSchema.optional(),
      }),
      response: { 200: z.array(CalendarEventSchema), 401: ReauthRequiredSchema, 503: z.string() },
      detail: {
        tags: ['Productivity'],
        summary: 'List Google Calendar events',
        description:
          'Returns events from the selected Google calendars of the owner (read through the mail core, which holds the Google grant) merged into a single list, sorted by start time ascending, within `[from, from + days)`. `from` defaults to now (upcoming events only); pass an earlier ISO date or datetime to include past events, e.g. the Monday of the current week. 422 on a malformed `from`. All-day events use YYYY-MM-DD for start/end; timed events use ISO timestamps. Attendees, organizer and video links are not carried by the mail core: `attendees` is empty. 401 `{error: "reauth_required", provider: "google", reauthUrl}` when the Google grant held by the mail core expired or was revoked (a person re-consents at `reauthUrl`, the consent page of the core); 503 if the mail core is unreachable, not configured or Google errors.',
        security: [{ BearerAuth: [] }],
      },
    },
  )
}
