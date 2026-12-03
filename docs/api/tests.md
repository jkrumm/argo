# API tests

Moved from `apps/api/AGENTS.md` §Tests. Read before running the API tests or adding a test.

## Tests

```bash
# Server tier: every *.server.test.ts, `--parallel=4`. A file calls `const db = useServerDatabase()` (src/test/server-database.ts):
# its hooks take a database from startTestDatabase of basalt-server/test (one private PostgreSQL cluster per run, a free
# loopback port, fsync off), load schema `usage` from src/test/fixtures/usage-schema.sql, run the file's migrations through
# runMigrations() and drop the database after the file. It needs the server binaries: Homebrew `postgresql@18`,
# /usr/lib/postgresql/18/bin, or PG_BIN_DIR.
bun test:api

# One file or a path filter (the script's own filter would add to it, so call bun test directly):
bun test --cwd apps/api src/routes/workouts.summary.server.test.ts

# Fast tier: every other *.test.ts, no DB (placeholder DATABASE_URL / API_SECRET come from the script):
bun run --cwd apps/api test:unit

# Both, as CI runs them:
make test test-server
```

> Schema `usage` is owned by usage-tracker in production and read by the role `argo` with SELECT only; a test's role owns its
> database, so the usage tests seed it with plain INSERTs and `usage.readonly.server.test.ts` proves the reads under a
> SELECT-only role. The `usage` fixture is a schema dump of usage-tracker's migrations, seed rows included; rebuild it with
> `scripts/gen-usage-fixture.sh [<migrations/pg dir>]` after a migration there that the usage tests need, and commit the result.
> A bare `bun test` in `apps/api` also runs the `*.server.test.ts` files, each with its own database, but without the
> script's `--parallel` and timeout.

The suffix decides the tier. A file that imports `db`, calls `runMigrations()` or seeds `usage` is `<name>.server.test.ts`; a
test that builds `createApp(fakeDeps())` is not.

Tests live alongside source files as `*.test.ts`:

- `src/lib/formulas.test.ts` — unit tests for pure formula functions (no DB)
- `src/env.test.ts` — env schema validation
- `src/clients/google-calendar.test.ts` — the mail core calendar client on an injected `fetchFn` (no DB; in `make check`): the window and bearer it sends, the event mapping, 409 `reauth_required` as a new consent, any other failure as a plain error
- `src/routes/exercises.auth.server.test.ts` — integration: wrong bearer 401, right bearer 200 through the full app (the DB-free guard cases are in `src/lib/auth-guard.test.ts`)
- `src/routes/relays.test.ts` — the three relays (`/finance`, `/models`, `/paper`) on in-memory ports (`fakeFinance`, `fakeModelPick`, `fakePaperCli`): guard, body caps, path allow-lists, `paper`'s failure-to-status map
- `src/routes/finance.test.ts` — `/finance/*` relay (`createApp` over `clients/finance-service.ts`) against a fake `fin serve` (no DB; in `make check`): status passthrough, 423/401/429/409, 503 on a dead service, and that the vault key never reaches logs or span attributes
- `src/routes/paper.test.ts` — `/paper/*` against a fake `hc` around a fake `paper` executable (no DB; in `make check`): refusal, timeout, unparseable output, core down, path escape, no scan or print without its POST (`docs/api/paper.md`)
- `src/routes/models.test.ts` — `GET /models/efficiency` relay against a fake modelpick server (no DB; in `make check`): bearer guard, no bearer forwarded, status passthrough, 503 on a dead service
- `src/serve-dashboard.test.ts`, `src/otlp-headers.test.ts` — native runtime serving + OTLP auth (no DB)
- `src/routes/walking-pad.test.ts` — `/walking-pad/*` on `createApp(fakeDeps)` with a stub session store and the in-memory live store (no DB; in `make check`); `walking-pad.server.test.ts` is the same routes on the real store, the daemon's contract: idempotent POST on `uuid`, delete, paged reconcile read, windowed reads, live
- `src/routes/openapi-auth.test.ts` — walks `/openapi/json` and asserts every non-public path answers 401 without a bearer (no DB; add a new public route to its `PUBLIC` set only on purpose)
- `src/routes/workouts.summary.server.test.ts` — integration: strength summary endpoint
- `src/routes/daily-metrics.summary.test.ts` — integration: health summary endpoint
- `src/routes/weight-log.summary.test.ts` — integration: weight summary endpoint

The fast tier (every `*.test.ts` that is not `*.server.test.ts`: `src/lib`, `src/clients`, `src/cron`, the env/runtime tests and the route tests that stub their upstreams) needs no database; the server tier runs in `make check` and CI beside it. It runs under `--parallel=4`: the files are spread over four worker processes, each file in its own global, so a test must not depend on state another file left behind. Integration tests seed fixtures in `beforeEach`/`afterEach` and require a live Postgres. The usage tests seed schema `usage` through `src/test/usage-seed.ts` (`seedUsageRecords` takes the records in the read model's column names and writes `usage.records`; `seedQuotaSamples`, `seedAccountPicks`, `seedIuPortal` and the `delete*` cleanups cover the other tables); `src/db/usage-source.server.test.ts` pins the `USAGE_ROWS` projection itself.

## A new route test

A route whose group has moved takes its ports from `deps`: `createApp(fakeDeps({ …fakes }))` in a `<name>.test.ts` (no database). A route that needs the real Postgres is a `<name>.server.test.ts` that takes `db` from `useServerDatabase()` and builds the app with `serverApp(db)` (`src/test/server-app.ts`). `src/routes/my-resource.server.test.ts` — seed fixtures in `beforeEach`/`afterEach`:

```ts
import { describe, it, expect, beforeEach, afterEach } from 'bun:test'
import { useServerDatabase } from '../test/server-database.js'
import { serverApp } from '../test/server-app.js'
import { myTable } from '../db/schema.js'

const db = useServerDatabase()
const app = serverApp(db)

beforeEach(async () => {
  await db.insert(myTable).values({ name: 'test' })
})
afterEach(async () => {
  await db.delete(myTable)
})

describe('GET /my-resource', () => {
  it('returns paginated results', async () => {
    const res = await app.handle(new Request('http://localhost/my-resource?page=1&limit=10'))
    const body = await res.json()
    expect(body.data).toBeArray()
    expect(typeof body.total).toBe('number')
  })
})
```
