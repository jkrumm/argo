import type { SourceClass } from '../../lib/queries/calendar'
import { isReauthRequired, reauthUrlOf } from '../../lib/auth'
import { FEED_LABEL } from './labels'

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
const WORK_STEP: SignInStep = {
  kind: 'command',
  hint: 'Re-seed on the laptop:',
  command: 'bun m365:auth:prod',
}

/**
 * The step for a failed source, or none when the failure is not a sign-in failure. Google re-consents
 * at the mail core, whose link rides the typed 401; without it there is nothing to follow.
 */
export function signInStep(source: SourceClass, error: unknown): SignInStep | undefined {
  if (!isAuthError(source, error)) return undefined
  if (source === 'work') return WORK_STEP
  const url = reauthUrlOf(error)
  return url ? { kind: 'link', url, label: 'Re-authorize' } : undefined
}
