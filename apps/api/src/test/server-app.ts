import { createApp } from '../app.js'
import { createGarminSync } from '../cron/garmin-sync.js'
import type { Db } from '../db/index.js'
import type { AppDeps } from '../ports/deps.js'
import { fakeGarmin } from '../ports/fake-garmin.js'
import { FAKE_API_SECRET, fakeDeps, silent } from '../ports/fakes.js'

/**
 * The whole app over the file's real Postgres (`useServerDatabase`, a `*.server.test.ts`) with the fakes of
 * everything else. The Garmin sync is the real one over `garmin` (a fake by default), `db`, `config` and
 * `clock` as overridden here. `handle` adds the bearer token the auth guard wants; the clock is the real one.
 */
export function serverApp(db: Db, overrides: Partial<AppDeps> = {}) {
  const base = fakeDeps({ db, clock: () => new Date(), ...overrides })
  const garmin = overrides.garmin ?? fakeGarmin()
  const garminSync =
    overrides.garminSync ??
    createGarminSync({ db: base.db, garmin, config: base.config, clock: base.clock, log: silent })
  const app = createApp({ ...base, garmin, garminSync })
  return {
    handle(request: Request) {
      const headers = new Headers(request.headers)
      headers.set('Authorization', `Bearer ${FAKE_API_SECRET}`)
      return app.handle(new Request(request, { headers }))
    },
  }
}
