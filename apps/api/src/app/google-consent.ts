import type { GoogleCalendar, OAuthStates } from '../ports/productivity.js'

export type ConsentOutcome =
  | { ok: true }
  | {
      ok: false
      reason: 'invalid_state' | 'provider_error' | 'missing_code' | 'exchange_failed'
      message: string
    }

/**
 * Finishes a Google consent: the `state` is spent first (so a replay fails), then the provider's error or a
 * missing code ends it, and only then does the code become saved tokens.
 */
export async function completeGoogleConsent(
  { google, states }: { google: GoogleCalendar; states: OAuthStates },
  query: { code?: string | undefined; error?: string | undefined; state?: string | undefined },
): Promise<ConsentOutcome> {
  if (!states.consume(query.state)) {
    return {
      ok: false,
      reason: 'invalid_state',
      message: 'Invalid or expired state parameter — start again at /oauth/google/init',
    }
  }
  if (query.error) {
    return { ok: false, reason: 'provider_error', message: `OAuth error: ${query.error}` }
  }
  if (!query.code) return { ok: false, reason: 'missing_code', message: 'Missing code parameter' }
  try {
    await google.exchangeCode(query.code)
    return { ok: true }
  } catch (error) {
    return {
      ok: false,
      reason: 'exchange_failed',
      message: error instanceof Error ? error.message : 'Token exchange failed',
    }
  }
}
