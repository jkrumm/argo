import { createApp } from '../app.js'
import { FAKE_API_SECRET, fakeDeps } from '../ports/fakes.js'
import { fakeStrength, type StrengthSeed } from '../ports/fake-strength.js'

/** `createApp` over the strength fakes, and a request helper that carries the bearer. */
export function strengthApp(seed: StrengthSeed = {}, now = new Date('2026-01-31T12:00:00.000Z')) {
  const strength = fakeStrength(seed)
  const app = createApp(fakeDeps({ ...strength, clock: () => now }))
  const call = (
    path: string,
    init: { method?: string; body?: unknown; token?: string | null } = {},
  ) =>
    app.handle(
      new Request(`http://localhost${path}`, {
        method: init.method ?? 'GET',
        headers: {
          ...(init.token === null
            ? {}
            : { Authorization: `Bearer ${init.token ?? FAKE_API_SECRET}` }),
          ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      }),
    )
  return { app, call, strength }
}
