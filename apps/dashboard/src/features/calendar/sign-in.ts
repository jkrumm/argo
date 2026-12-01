import type { SourceClass } from '../../lib/queries/calendar'
import { isReauthRequired } from '../../lib/auth'
import { FEED_LABEL } from './labels'

/** Google re-authorizes in the browser: the consent flow starts here. */
export const GOOGLE_REAUTH_URL = '/api/oauth/google/init'

/** The next step for a source whose sign-in failed: a link the owner follows, or a command the owner runs. */
export type SignInStep =
  | { kind: 'link'; url: string; label: string }
  | { kind: 'command'; hint: string; command: string }

/**
 * A failure a refetch cannot fix. Google says so with its typed 401; Microsoft 365 answers 503
 * "not authenticated".
 */
export function isAuthError(source: SourceClass, error: unknown): boolean {
  if (source === 'personal') return isReauthRequired(error)
  return error !== null && typeof error === 'object' && 'status' in error && error.status === 503
}

export function failureReason(source: SourceClass, error: unknown): string {
  if (isAuthError(source, error)) return 'token expired.'
  if (error instanceof Error) return error.message
  return `could not load ${FEED_LABEL[source]} events.`
}

/** The Microsoft 365 grant is re-seeded from the laptop. */
const STEPS: Record<SourceClass, SignInStep> = {
  personal: { kind: 'link', url: GOOGLE_REAUTH_URL, label: 'Re-authorize' },
  work: { kind: 'command', hint: 'Re-seed on the laptop:', command: 'bun m365:auth:prod' },
}

/** The step for a failed source, or none when the failure is not a sign-in failure. */
export function signInStep(source: SourceClass, error: unknown): SignInStep | undefined {
  return isAuthError(source, error) ? STEPS[source] : undefined
}
