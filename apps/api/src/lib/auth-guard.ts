import { createHash, timingSafeEqual } from 'node:crypto'
import { Elysia } from 'elysia'
import { env } from '../env.js'

// Both sides are compared as SHA-256 digests: equal length, so `timingSafeEqual` leaks neither the
// secret's bytes nor its length through the response time.
const digest = (value: string) => createHash('sha256').update(value).digest()

// Global Bearer auth guard for every non-public route.
//
// `as: 'scoped'` is required so the lifecycle propagates to sibling plugins
// mounted after this guard (default `local` only reaches descendants of this
// instance, which left /m365 and /atlassian unguarded historically). See
// dotfiles/rules/elysia.md → "Encapsulation".
//
// Auth runs in `onTransform` (before schema validation) so unauthenticated
// requests can't trigger 422 body-echo responses, and so the validator's CPU
// time is reserved for callers that have already proven the token. Reads the
// Authorization header directly because the `bearer` plugin derives its value
// after `transform`.
function guard(secretDigest: () => Buffer) {
  return new Elysia({ name: 'auth' }).onTransform({ as: 'scoped' }, ({ request, status }) => {
    const header = request.headers.get('authorization')
    const token = header?.startsWith('Bearer ') ? header.slice(7) : null
    if (!token || !timingSafeEqual(digest(token), secretDigest())) {
      throw status(401, 'Unauthorized')
    }
  })
}

export function createAuthGuard(secret: string) {
  const secretDigest = digest(secret)
  return guard(() => secretDigest)
}

// Compatibility for the group tests that mount their routes behind the guard themselves; deleted by the
// last group row. The secret is read on the first request, so importing this module needs no variable.
let envDigest: Buffer | undefined
export const authGuard = guard(() => (envDigest ??= digest(env.API_SECRET)))
