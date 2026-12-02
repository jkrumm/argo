import type { CalendarEventItem } from '../clients/google-calendar.js'
import { GoogleReauthRequired, type GoogleCalendar } from '../ports/productivity.js'

export type CalendarOutcome =
  | { ok: true; events: CalendarEventItem[] }
  | { ok: false; reason: 'reauth_required'; reauthUrl: string | undefined }
  | { ok: false; reason: 'upstream'; message: string }

/** The owner's Google calendars (read through the mail core) in `[from, from + days)`; a refused call is an outcome, not a throw. */
export async function listCalendar(
  google: GoogleCalendar,
  query: { days?: string | undefined; from?: string | undefined },
): Promise<CalendarOutcome> {
  try {
    const events = await google.listEvents(
      query.days ? Number(query.days) : undefined,
      query.from ? new Date(query.from) : undefined,
    )
    return { ok: true, events }
  } catch (error) {
    if (error instanceof GoogleReauthRequired) {
      return { ok: false, reason: 'reauth_required', reauthUrl: error.reauthUrl }
    }
    return {
      ok: false,
      reason: 'upstream',
      message: error instanceof Error ? error.message : 'Google API error',
    }
  }
}
