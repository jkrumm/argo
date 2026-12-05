# apps/api route groups

Each group's ports, adapters, fakes and tests. Read the section of the group you change before changing it.

<!-- moved out of apps/api/AGENTS.md, marker groups-2395-a7c1 -->

## Ops group (line, machines, Uptime Kuma)

`opsRoutes(deps)` (`routes/ops.ts`) mounts `/uptime-kuma`, `/line` and `/machines`. Ports in `ports/ops.ts`: `ClickHouse` (one `query`; adapter `clients/clickhouse.ts`) and `UptimeSnapshot` (`getSnapshot()`; adapter `UptimeKumaClient`, which `compose.ts` starts in `jobs.start()` and stops in `jobs.stopUptimeKuma`). Fakes in `ports/fakes.ts`: `fakeClickHouse({ answer, fail, configured })` records its calls, `fakeUptimeSnapshot(snapshot)` fixes the body. The routes read the clock from `deps.clock`. The client takes its socket, clock and stale-check timer as an optional runtime (`clients/uptime-kuma.test.ts` advances them by hand). Tests: `routes/{line,machines,uptime-kuma}.test.ts` call `createApp(fakeDeps(…)).handle(…)`; the query modules keep their own tests in `lib/`.

## Reading group (shelf, matching, Hardcover sync)

`readingRoutes(deps)` (`routes/reading.ts`) mounts `/reading`. Ports in `ports/reading.ts`: `Hardcover` (adapter `createHardcover` in `clients/hardcover.ts`), `BookStore` (every statement of the group, `lib/book-store.ts`; no fake, its tests are `*.server.test.ts`), `ReadingLink` (homelab stats pull and shelf push), `MatchJudge` (the model call of the match scan) and `ReadingJobs`, the `sync` and `reconcile` jobs that `POST /reading/sync` and the two crons call, each one run at a time. `composeReading` (`lib/reading-jobs.ts`) builds them for `compose.ts`; `fakeHardcover()`, `fakeReadingLink()` and `fakeMatchJudge()` in `ports/fakes.ts` stand in for tests, which take a real database through `fakeDeps({ db })` (`test/reading-seed.ts` has the builders). Tests, the link's commands and the job order: `docs/api/integrations.md`.

## WalkingPad group

`walkingPadRoutes(deps)` (`routes/walking-pad.ts`) mounts `/walking-pad`. Ports in `ports/walking-pad.ts` (`WalkingPadStore`: SQL, adapter `lib/walking-pad-store.ts`, no fake; `LiveSnapshotStore`: one in-memory slot, `lib/walking-pad-live.ts`, which `fakeDeps` uses too). Use cases are plain functions over the ports in `lib/walking-pad-service.ts`; the formulas stay pure in `lib/walking-pad-formulas.ts`. `routes/walking-pad.test.ts` runs `createApp(fakeDeps({ walkingPad: stub }))` with a stub store written in the test; `routes/walking-pad.server.test.ts` runs the same app on the real store and pins the SQL.

## Productivity group (calendar, M365, TickTick)

`routes/productivity.ts` mounts TickTick, calendar and M365 behind the guard. Ports are in `src/ports/productivity.ts` (`GoogleCalendar`, `M365`, `LabelsStore`, `TickTick`), their fakes in `src/ports/fakes.ts` (each records `calls`). The real adapters are `clients/{google-calendar,m365,ticktick,oauth-token-store,m365-labels-store}.ts`, built in one line by `clients/productivity.ts` from `config` (`google-calendar` reads the mail core; the M365 grant sits in a token file under `DATA_DIR`). Logic lives in `src/app/` (`calendar`, `ticktick`, `m365-important`): plain functions over the ports that return a value or an outcome and never touch `status()`. A route test is `createApp(fakeDeps({ ticktick: fakeTickTick({ … }) })).handle(…)`; a client test injects `fetchFn` and, for the token files, a temp `DATA_DIR`. `routes/productivity.public.test.ts` pins the two public paths.

## Mail group (topics, digest, cleanup)

`routes/mail.ts` (`createMailRoutes(deps)`) mounts `/mail/*` behind the guard. The port is `MailCore` in `clients/mail-core.ts` (re-exported as `MailPorts` in `src/ports/mail.ts`), its fake `fakeMailCore` in `src/ports/fakes.ts` (records `calls`), the adapter `createMailCore(config)` built in `compose.ts`. The core's paths are `/topics`, `/topics/:id` and `/digest` (its README §API; the calendar's are under `/api/calendar`). `routes/mail.test.ts` holds both tests: the route on `fakeMailCore`, the client against a loopback `Bun.serve` standing in for the core. `routes/mail-cleanup.ts` (`createMailCleanupRoutes`, `/mail/cleanup/*`) is a relay behind the owner key: its port `MailCleanup` (fake `fakeMailCleanup`, adapter `createMailCleanup`) holds the core's `session` token, and `routes/mail-cleanup.test.ts` runs `createApp` over the real adapter against a loopback fake core. `docs/api/mail.md`.

## Astro group

`astroRoutes(deps)` (`routes/astro.ts`) mounts `/astro` and has no database. The ports `WeatherSource`, `AtlasSource`, `TerrainSource`, `Geocoder` and the sentence writer `complete` are `deps.astro` (`src/ports/astro.ts`); their fakes (`astro-fakes.ts`, recording calls) and fixtures (`astro-fixtures.ts`) sit beside them; the real adapters are `src/clients/astro-sources.ts`, built in `compose.ts` from `config`. The use cases are plain functions in `src/app/astro-*.ts` that return a value or a typed failure and never call `status()`; `routes/astro.ts` parses, calls and maps to status, headers and ETag, with its schemas in `astro.schemas.ts` and its wire serializers in `astro.serialize.ts`. The scoring and the ephemeris stay pure functions in `src/lib/astro-*.ts`. `routes/astro*.test.ts` (one file per cost block so `--parallel=4` spreads them; the shared `build`, `get` and `blockNetwork` are in `astro.harness.ts`) call `createApp(fakeDeps({ astro }))` with `fetch` replaced by a function that throws, so a missing fake fails the case.

## Garmin Health group

`createApp` mounts it once, `healthRoutes(deps)` in `src/routes/garmin-health.ts`: daily metrics, recovery, training load, fitness direction, activities, weight log, skinfold log and user profile, each a `createXRoutes({ db, clock, … })`. The port is `GarminSource` (`src/ports/garmin.ts`; real adapter `createGarminClient` in `src/clients/garmin.ts`, fake `fakeGarmin()` in `src/ports/fake-garmin.ts`). `deps.garminSync` (`createGarminSync` in `src/cron/garmin-sync.ts`) is the one sync of the process: the 6-hourly cron job and `POST /daily-metrics/refresh` share its single-flight guard, and `fakeDeps()` carries `fakeGarminSync()`, a sync that does nothing; a test of the real sync builds `createGarminSync` over `fakeGarmin()` (`serverApp()` does). SQL stays in the route factories over `deps.db`; there is no store fake, so the tests that read or write rows are `*.server.test.ts`:

- `routes/garmin-health.test.ts`: the guard (401) and request validation (422) of every route, on fake deps.
- `routes/garmin-health.server.test.ts`, `routes/{daily-metrics.summary,recovery,training-load,fitness-direction,weight-log.series,weight-log.summary,skinfold-log.summary}.server.test.ts`: the routes over Postgres through `serverApp()` (`src/test/server-app.ts`: real `db`, the bearer header added).
- `routes/daily-metrics.refresh.server.test.ts`, `cron/garmin-sync.server.test.ts`: a refresh and a sync driven by `fakeGarmin()`, no network.

## Usage group (/usage/*)

`createUsageRoutes(deps)` mounts `/usage`; its sub-factories (`routes/usage-*.ts`) only parse, call and map. The port is `UsageSource` (`ports/usage.ts`): one read-only method per read of schema `usage` (the role has SELECT only; no method takes a statement), SQL in `adapters/usage-source.ts`, use cases in `app/usage-*.ts`. `fakeUsageSource({ method })` (`ports/usage-fake.ts`) answers empty. DB-free tests: `routes/usage.<resource>.test.ts` via `test/handle.ts`; Postgres tests: `usage.*.server.test.ts` via `test/usage-db.ts`, and `usage.readonly.server.test.ts` runs every read under a SELECT-only role. `scripts/gen-usage-fixture.sh --check` proves the fixture equals usage-tracker's migrations. Details: `docs/api/usage-*.md`.

## Relays (finance, paper, models)

`routes/relays.ts` mounts `/finance`, `/models` and `/paper`; they own no data and use only ports (`src/ports/relays.ts`): `FinanceService` and `ModelPick` answer the relayed `Response` (adapters `clients/finance-service.ts`, `clients/modelpick.ts`), `PaperCli` answers a typed `PaperResult` (adapter `lib/paper.ts`, which runs `hc exec`). The adapters keep the upstream's status and body, the 503 and the telemetry masking; the routes keep the guard, body caps, path allow-lists and `paper`'s failure-to-status map. Fakes: `fakeFinance`, `fakeModelPick`, `fakePaperCli` (`ports/fakes.ts`); `routes/relays.test.ts` runs the routes on them, while `finance.test.ts`, `finance.stream.test.ts`, `models.test.ts` and `paper.test.ts` run `createApp` over the real adapters against a loopback fake upstream, or `test/fake-hc.ts` around `test/fake-paper.ts` (child processes). The group has no Postgres test.

## Strength group (exercises, workouts, strength analytics, gym, workout draft)

Moved onto `createApp(deps)`; no file of it imports `db`, `env` or a client singleton.

- Ports: `src/ports/strength.ts` (`ExerciseCatalog`, `WorkoutStore`, `BodyStore` for weigh-ins, profile and Garmin daily rows, `GymStore`, `DraftStore`). Postgres adapters: `src/adapters/strength-postgres.ts`, built in `compose.ts`. In-memory fakes: `src/ports/fake-strength.ts` (`fakeStrength(seed)`, already inside `fakeDeps()`).
- Use cases: `src/app/strength/{workouts,analytics,gym,drafts}.ts` are plain functions over the ports; they return a value or `{ ok: false, error }` and never call `status()`. The arithmetic stays in `lib/strength-formulas.ts` and `lib/formulas.ts`; the routes (`routes/{exercises,workouts,strength,gym,workout-draft}.ts`) parse, call and map to status codes.
- Tests: `src/test/strength-app.ts` gives route tests `strengthApp(seed).call(path)` over the fakes (bearer included). `src/test/strength-store-contract.ts` runs one set of store cases over the fake (`ports/fake-strength.test.ts`) and over Postgres (`adapters/strength-postgres.server.test.ts`), so the fake cannot drift; a new store method gets a contract case first. Server-tier route tests take their deps from `src/test/strength-server.ts`.
