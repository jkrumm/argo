import { describe, expect, it } from 'bun:test'
import { isReauthRequired, isUnauthorizedError } from '../../lib/auth'
import { failureReason, signInStep } from './sign-in'

const CORE_LINK = 'https://mail.example/oauth/google/init'
const googleExpired = {
  status: 401,
  value: { error: 'reauth_required', provider: 'google', reauthUrl: CORE_LINK },
}

describe('signInStep', () => {
  it('sends Google to the mail core consent page its typed 401 names', () => {
    expect(signInStep('personal', googleExpired)).toEqual({
      kind: 'link',
      url: CORE_LINK,
      label: 'Re-authorize',
    })
  })
  it('offers no link when the API did not name one or it is not https', () => {
    const bare = { status: 401, value: { error: 'reauth_required', provider: 'google' } }
    expect(signInStep('personal', bare)).toBeUndefined()
    const unsafe = { status: 401, value: { error: 'reauth_required', reauthUrl: 'javascript:x' } }
    expect(signInStep('personal', unsafe)).toBeUndefined()
  })
  it('gives Microsoft 365 the re-seed command, not a link', () => {
    expect(signInStep('work', { status: 503 })).toEqual({
      kind: 'command',
      hint: 'Re-seed on the laptop:',
      command: 'bun m365:auth:prod',
    })
  })
  it('has no step for a failure that is not a sign-in failure', () => {
    expect(signInStep('work', new Error('boom'))).toBeUndefined()
    expect(signInStep('personal', { status: 503 })).toBeUndefined()
    expect(signInStep('work', null)).toBeUndefined()
  })
})

describe('the two kinds of 401', () => {
  it('keeps the browser signed in when only the Google grant expired', () => {
    expect(isReauthRequired(googleExpired)).toBe(true)
    expect(isUnauthorizedError(googleExpired)).toBe(false)
  })
  it('signs out on the session guard’s own 401', () => {
    const session = { status: 401, value: 'Unauthorized' }
    expect(isReauthRequired(session)).toBe(false)
    expect(isUnauthorizedError(session)).toBe(true)
  })
})

describe('failureReason', () => {
  it('names a sign-in failure, then the error message, then the source', () => {
    expect(failureReason('personal', googleExpired)).toBe('token expired.')
    expect(failureReason('work', { status: 503 })).toBe('token expired.')
    expect(failureReason('personal', new Error('boom'))).toBe('boom')
    expect(failureReason('personal', 'x')).toBe('could not load Google events.')
  })
})
