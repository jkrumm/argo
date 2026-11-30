import { randomBytes } from 'node:crypto'

const TTL_MS = 10 * 60 * 1000
// `/oauth/google/init` needs no credential, so the pending set is bounded: the oldest goes first.
const MAX_PENDING = 100

/**
 * Pending OAuth `state` values: random, single use, valid for ten minutes. Held in process memory
 * (one process serves the API), so a restart voids a consent flow that is still open.
 */
export function createOAuthStates(now: () => number = Date.now) {
  const expiries = new Map<string, number>()

  function issue(): string {
    for (const [state, expiresAt] of expiries) {
      if (expiresAt > now() && expiries.size < MAX_PENDING) break
      expiries.delete(state)
    }
    const state = randomBytes(32).toString('base64url')
    expiries.set(state, now() + TTL_MS)
    return state
  }

  /** True once per issued, unexpired value. */
  function consume(state: string | undefined): boolean {
    if (!state) return false
    const expiresAt = expiries.get(state)
    expiries.delete(state)
    return expiresAt !== undefined && expiresAt > now()
  }

  return { issue, consume }
}
