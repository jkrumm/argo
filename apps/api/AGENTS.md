# apps/api — Elysia + Bun + Postgres

## Database

- **Postgres 18** — production and local dev are the same cluster: the mini's database `shared` on `:5432` (`~/SourceRoot/vps/compose.dev.yml`), where `argo` sits next to the `usage` schema it reads (`usage-tracker` owns it; role `argo` has SELECT only) and `agent_workflows` stays a separate database (read-only role `argo_agw_ro`).
- Schema: `argo` (all tables qualified as `argo.<table>`), owned by role `argo` (limit 20, shared with the main database). The API's pool is `max` 10 plus one migration connection at boot, named `argo-api`, with statement 30 s, lock 10 s and idle-in-transaction 60 s limits (`src/db/index.ts`). Role and database come from `cd ~/SourceRoot/vps && make db-shared` (idempotent); `argo` holds CREATE on `shared` because drizzle's migrator runs `CREATE SCHEMA IF NOT EXISTS`.
- Role password: `op://vps/argo/DB_PASSWORD` (tkrumm account).

### Local dev

```bash
# 1. Start shared dev infra (Postgres + ClickStack), once: make db-shared
cd ~/SourceRoot/vps && make up && make db-shared && cd -

# 2. (Optional) Replace the local shared.argo with a fresh, checksum-verified copy of prod (MacBook only)
bun db:sync          # = make db-sync; scripts/db-sync.sh documents the guards

# 3. Start API + dashboard concurrently (runs migrations on API boot)
bun dev
```

### Migrations

Generated SQL files live in `apps/api/drizzle/`, committed to git, and applied automatically on boot via `runMigrations()` in `src/db/index.ts` (before `compose.ts` builds the pool). **There is no manual prod migrate step** — `make deploy` (root `AGENTS.md` §Deploy) boots the new release, which migrates before serving traffic. Boot migrations hold a Postgres advisory lock, so overlapping boots serialise.

The migration journal lives in `argo.__drizzle_migrations` (argo's own schema), not the default shared `drizzle` schema — set via `migrations.schema` in `drizzle.config.ts` and `migrationsSchema` in `runMigrations()`. See `~/SourceRoot/vps/AGENTS.md` → "Postgres Schema Model" for the cluster-wide convention.

**Workflow**

```bash
# 1. (optional, for risky migrations) refresh local data to match prod shape
bun db:sync

# 2. edit src/db/schema.ts

# 3. generate SQL — no DB needed; drizzle-kit diffs schema.ts against drizzle/*.sql
bun run --cwd apps/api db:generate

# 4. apply locally and test (or restart `bun dev`)
bun db:migrate

# 5. commit + push, then `make deploy` → migration runs on prod boot
git add apps/api/drizzle apps/api/src/db/schema.ts
```

## Adding a Route

The API is `createApp(deps)` (`src/app.ts`): it reads no environment variable and no module-level `db`. `src/index.ts` parses the environment once and builds the real deps in `src/compose.ts`. A route is a factory over the ports it needs; its test calls `createApp` with fakes. Schema change first, if any: `src/db/schema.ts`, then `bun run --cwd apps/api db:generate` and `bun db:migrate`.

```ts
// src/routes/gym.ts
export function createGymRoutes({ db }: Pick<AppDeps, 'db'>) {
  return new Elysia({ prefix: '/gym' }).get('', async () => loadGym(db), {
    response: GymSchema,
    detail: { tags: ['Strength'], summary: '…', description: '…', security: [{ BearerAuth: [] }] },
  })
}
```

`detail` needs a tag from `.claude/rules/openapi.md` and a description that says when to call the route. Pagination, naming, transactions: `.claude/rules/routes.md`.

**A group adds a port and mounts its routes** (each step touches a different file, so groups rarely conflict):

1. `src/ports/<group>.ts`: the dependency as a type with one method per thing the routes ask (`Garmin`, not the client class), and its fake in `src/ports/fakes.ts`.
2. `src/ports/deps.ts`: `AppDeps = CoreDeps & <Group>Ports`.
3. `src/compose.ts`: one line in `deps` that builds the real adapter from `config`; a poller or job goes into `jobs`, a pool or socket into `release`.
4. `src/app.ts`: replace the group's `.use(...)` lines with `.use(createXRoutes(deps))`, below `createAuthGuard`. Above it a route is public; the public paths are `GET /`, `GET /health` and `GET /oauth/google/{init,callback}`.
5. Test: `createApp(fakeDeps({ garmin: fakeGarmin() })).handle(new Request('http://localhost/…'))`. A test that needs a real Postgres is `<name>.server.test.ts` and takes `db` from the run's `DATABASE_URL`.
6. `make spec`, commit `openapi.json`. Also read `.claude/rules/elysia-zod.md` (Zod limits) and `weekly-aggregation.md`.

Until a group has moved, its files still import `env`, `db`, `client` and `authGuard`: they read on first use, so the root builds with no variable set. The last group row deletes them, and `src/test/app.ts`.

## Ops group (line, machines, Uptime Kuma)

`opsRoutes(deps)` (`routes/ops.ts`) mounts `/uptime-kuma`, `/line` and `/machines`. Ports in `ports/ops.ts`: `ClickHouse` (one `query`; adapter `clients/clickhouse.ts`) and `UptimeSnapshot` (`getSnapshot()`; adapter `UptimeKumaClient`, which `compose.ts` starts in `jobs.start()` and stops in `jobs.stopUptimeKuma`). Fakes in `ports/fakes.ts`: `fakeClickHouse({ answer, fail, configured })` records its calls, `fakeUptimeSnapshot(snapshot)` fixes the body. The routes read the clock from `deps.clock`. The client takes its socket, clock and stale-check timer as an optional runtime (`clients/uptime-kuma.test.ts` advances them by hand). Tests: `routes/{line,machines,uptime-kuma}.test.ts` call `createApp(fakeDeps(…)).handle(…)`; the query modules keep their own tests in `lib/`.

## Reading group (shelf, matching, Hardcover sync)

`readingRoutes(deps)` (`routes/reading.ts`) mounts `/reading`. Ports in `ports/reading.ts`: `Hardcover` (adapter `createHardcover` in `clients/hardcover.ts`), `BookStore` (every statement of the group, `lib/book-store.ts`; no fake, its tests are `*.server.test.ts`), `ReadingLink` (homelab stats pull and shelf push), `MatchJudge` (the model call of the match scan) and `ReadingJobs`, the `sync` and `reconcile` jobs that `POST /reading/sync` and the two crons call, each one run at a time. `composeReading` (`lib/reading-jobs.ts`) builds them for `compose.ts`; `fakeHardcover()`, `fakeReadingLink()` and `fakeMatchJudge()` in `ports/fakes.ts` stand in for tests, which take a real database through `fakeDeps({ db })` (`test/reading-seed.ts` has the builders). Tests, the link's commands and the job order: `docs/api/integrations.md`.

## WalkingPad group

`walkingPadRoutes(deps)` (`routes/walking-pad.ts`) mounts `/walking-pad`. Ports in `ports/walking-pad.ts` (`WalkingPadStore`: SQL, adapter `lib/walking-pad-store.ts`, no fake; `LiveSnapshotStore`: one in-memory slot, `lib/walking-pad-live.ts`, which `fakeDeps` uses too). Use cases are plain functions over the ports in `lib/walking-pad-service.ts`; the formulas stay pure in `lib/walking-pad-formulas.ts`. `routes/walking-pad.test.ts` runs `createApp(fakeDeps({ walkingPad: stub }))` with a stub store written in the test; `routes/walking-pad.server.test.ts` runs the same app on the real store and pins the SQL.

## Productivity group (calendar, Google OAuth, M365, TickTick)

`routes/productivity.ts` mounts TickTick, calendar and M365 behind the guard; `routes/oauth.ts` (the two public Google routes) mounts above it. Ports are in `src/ports/productivity.ts` (`GoogleCalendar`, `M365`, `LabelsStore`, `TickTick`, `OAuthStates`), their fakes in `src/ports/fakes.ts` (each records `calls`; `fakeOAuthStates` is the in-memory adapter itself). The real adapters are `clients/{google,m365,ticktick,oauth-token-store,m365-labels-store}.ts`, built in one line by `clients/productivity.ts` from `config` (both OAuth grants share one token file under `DATA_DIR`). Logic lives in `src/app/` (`calendar`, `google-consent`, `ticktick`, `m365-important`): plain functions over the ports that return a value or an outcome and never touch `status()`. A route test is `createApp(fakeDeps({ ticktick: fakeTickTick({ … }) })).handle(…)`; a client test injects `fetchFn` and, for the token files, a temp `DATA_DIR`. `routes/productivity.public.test.ts` pins the four public paths.

## Astro group

`astroRoutes(deps)` (`routes/astro.ts`) mounts `/astro` and has no database. The ports `WeatherSource`, `AtlasSource`, `TerrainSource`, `Geocoder` and the sentence writer `complete` are `deps.astro` (`src/ports/astro.ts`); their fakes (`astro-fakes.ts`, recording calls) and fixtures (`astro-fixtures.ts`) sit beside them; the real adapters are `src/clients/astro-sources.ts`, built in `compose.ts` from `config`. The use cases are plain functions in `src/app/astro-*.ts` that return a value or a typed failure and never call `status()`; `routes/astro.ts` parses, calls and maps to status, headers and ETag, with its schemas in `astro.schemas.ts` and its wire serializers in `astro.serialize.ts`. The scoring and the ephemeris stay pure functions in `src/lib/astro-*.ts`. `routes/astro.test.ts` calls `createApp(fakeDeps({ astro }))` with `fetch` replaced by a function that throws, so a missing fake fails the case.

## Garmin Health group

`createApp` mounts it once, `healthRoutes(deps)` in `src/routes/garmin-health.ts`: daily metrics, recovery, training load, fitness direction, activities, weight log, skinfold log and user profile, each a `createXRoutes({ db, clock, … })`. The port is `GarminSource` (`src/ports/garmin.ts`; real adapter `createGarminClient` in `src/clients/garmin.ts`, fake `fakeGarmin()` in `src/ports/fake-garmin.ts`). `deps.garminSync` (`createGarminSync` in `src/cron/garmin-sync.ts`) is the one sync of the process: the 6-hourly cron job and `POST /daily-metrics/refresh` share its single-flight guard, and `fakeDeps()` carries `fakeGarminSync()`, a sync that does nothing; a test of the real sync builds `createGarminSync` over `fakeGarmin()` (`serverApp()` does). SQL stays in the route factories over `deps.db`; there is no store fake, so the tests that read or write rows are `*.server.test.ts`:

- `routes/garmin-health.test.ts`: the guard (401) and request validation (422) of every route, on fake deps.
- `routes/garmin-health.server.test.ts`, `routes/{daily-metrics.summary,recovery,training-load,fitness-direction,weight-log.series,weight-log.summary,skinfold-log.summary}.server.test.ts`: the routes over Postgres through `serverApp()` (`src/test/server-app.ts`: real `db`, the bearer header added).
- `routes/daily-metrics.refresh.server.test.ts`, `cron/garmin-sync.server.test.ts`: a refresh and a sync driven by `fakeGarmin()`, no network.

## Usage group (/usage/*)

`createUsageRoutes(deps)` mounts `/usage`; its sub-factories (`routes/usage-*.ts`) only parse, call and map. The port is `UsageSource` (`ports/usage.ts`): one read-only method per read of schema `usage` (the role has SELECT only; no method takes a statement), SQL in `adapters/usage-source.ts`, use cases in `app/usage-*.ts`. `fakeUsageSource({ method })` (`ports/usage-fake.ts`) answers empty. DB-free tests: `routes/usage.<resource>.test.ts` via `test/handle.ts`; Postgres tests: `usage.*.server.test.ts` via `test/usage-db.ts`, and `usage.readonly.server.test.ts` runs every read under a SELECT-only role. `scripts/gen-usage-fixture.sh --check` proves the fixture equals usage-tracker's migrations. Details: `docs/api/usage-*.md`.

## Test tiers

- `*.test.ts` is DB-free: `bun run --cwd apps/api test:unit` runs every one (a glob, `--parallel=4`), with placeholder `DATABASE_URL`/`API_SECRET`.
- `*.server.test.ts` needs Postgres: `bun test:api` (`scripts/test.sh`) starts a private PostgreSQL 18 in a temp directory (unix socket, no port; `initdb` from `postgresql@18` or `PG_BIN_DIR`), loads schema `usage` from the committed `src/test/fixtures/usage-schema.sql`, runs the tier and deletes the cluster. It touches no shared database. `scripts/gen-usage-fixture.sh` rebuilds the fixture from a usage-tracker checkout when one of its migrations changes the schema.
- `make check` and CI run both tiers; the workflow installs Postgres 18 for the second. `basalt-server/test` is not on npm, so the launcher stays this script.
- Measured, the mini: fast tier (dashboard and API) 12 s, server tier 9 s. CI (hosted runner), 2 min 3 s per run against 1 min 26 s before the server tier: 29 s of it installs Postgres 18, `make check` with both tiers takes 65 s.

## Relays (finance, paper, models)

`routes/relays.ts` mounts `/finance`, `/models` and `/paper`; they own no data and use only ports (`src/ports/relays.ts`): `FinanceService` and `ModelPick` answer the relayed `Response` (adapters `clients/finance-service.ts`, `clients/modelpick.ts`), `PaperCli` answers a typed `PaperResult` (adapter `lib/paper.ts`, which runs `hc exec`). The adapters keep the upstream's status and body, the 503 and the telemetry masking; the routes keep the guard, body caps, path allow-lists and `paper`'s failure-to-status map. Fakes: `fakeFinance`, `fakeModelPick`, `fakePaperCli` (`ports/fakes.ts`); `routes/relays.test.ts` runs the routes on them, while `finance.test.ts`, `finance.stream.test.ts`, `models.test.ts` and `paper.test.ts` run `createApp` over the real adapters against a loopback fake upstream, or `test/fake-hc.ts` around `test/fake-paper.ts` (child processes). The group has no Postgres test.

## Strength group (exercises, workouts, strength analytics, gym, workout draft)

Moved onto `createApp(deps)`; no file of it imports `db`, `env` or a client singleton.

- Ports: `src/ports/strength.ts` (`ExerciseCatalog`, `WorkoutStore`, `BodyStore` for weigh-ins, profile and Garmin daily rows, `GymStore`, `DraftStore`). Postgres adapters: `src/adapters/strength-postgres.ts`, built in `compose.ts`. In-memory fakes: `src/ports/fake-strength.ts` (`fakeStrength(seed)`, already inside `fakeDeps()`).
- Use cases: `src/app/strength/{workouts,analytics,gym,drafts}.ts` are plain functions over the ports; they return a value or `{ ok: false, error }` and never call `status()`. The arithmetic stays in `lib/strength-formulas.ts` and `lib/formulas.ts`; the routes (`routes/{exercises,workouts,strength,gym,workout-draft}.ts`) parse, call and map to status codes.
- Tests: `src/test/strength-app.ts` gives route tests `strengthApp(seed).call(path)` over the fakes (bearer included). `src/test/strength-store-contract.ts` runs one set of store cases over the fake (`ports/fake-strength.test.ts`) and over Postgres (`adapters/strength-postgres.server.test.ts`), so the fake cannot drift; a new store method gets a contract case first. Server-tier route tests take their deps from `src/test/strength-server.ts`.

## The committed spec

`openapi.json` is the wire contract: `make check` fails on any byte it differs from the app, and on a listed status of a JSON route without a schema. It cannot see a status the spec does not list: add a new error status to the route's `response` map by hand. A route that answers a raw `Response` documents it in `detail.responses[…].content`. Exempt, mirrored in `EXEMPT` of `scripts/spec.ts` (the 410 routes are hidden by design):

- `/openapi`, `/openapi/json`: the plugin's own UI and spec.
- `/oauth/google/init`: a redirect.
- `/astro/tiles/lp/{year}/{z}/{x}/{y}`: a PNG.
- `/finance/status`, `/unlock`, `/lock`, `/sync`, `/sync-runs`, `/finance/api/*` (GET, POST): relay of `fin serve`'s own status and body.
- `/finance/api/market/stream`: server-sent events.
- `/models/efficiency`: relay of modelpick's own status and body.
- `/paper/scan/pages/{part}/{page}`, `/paper/inbox/{name}/pdf` and `/thumb`, `/paper/docs/{id}/pdf` and `/text`: images, files and plain text.

## Further reference

Before changing anything below, Read the doc first: these sections moved out of this file verbatim.

- `bun db:sync` internals, a dropped or unused table: `docs/api/database.md`
- Running or adding API tests (`bun test:api` is the server tier; a bare `bun test` fails the `*.server.test.ts` files): `docs/api/tests.md`
- OTel env vars, the native mini runtime, the production LaunchAgent: `docs/api/runtime.md`
- Usage quota, picker decisions, the models relay: `docs/api/usage-quota.md`
- Usage page: IU portal, flow: `docs/api/usage-iu-portal.md`
- Usage page: credit pace, router, demand: `docs/api/usage-pace.md`
- `/finance/*` (the `fin serve` relay): `docs/api/finance.md`
- `/paper/*` (the `paper` CLI through `hc exec`: scan, inbox, document index, print): `docs/api/paper.md`
- Line and Machines (ClickHouse reads): `docs/api/clickhouse-reads.md`
- `/mail/*` (the email-gateway topics relay): `docs/api/mail.md`
- Reading (Hardcover, homelab link) and Garmin: `docs/api/integrations.md`
- Google and M365 tokens, seeding, access control: `docs/api/google-m365.md`
