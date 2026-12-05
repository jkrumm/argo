# apps/api — Elysia + Bun + Postgres

This server is on `basalt-server` (lifecycle, telemetry, health; `node_modules/basalt-server/AGENTS.md`); Elysia 1 stays until row be-argo-e2.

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
4. `src/app.ts`: replace the group's `.use(...)` lines with `.use(createXRoutes(deps))`, below `createAuthGuard`. Above it a route is public; the public paths are `GET /` and `GET /health`.
5. Test: `createApp(fakeDeps({ garmin: fakeGarmin() })).handle(new Request('http://localhost/…'))`. A test that needs a real Postgres is `<name>.server.test.ts` and takes `db` from `useServerDatabase()`.
6. `make spec`, commit `openapi.json`. Also read `.claude/rules/elysia-zod.md` (Zod limits) and `weekly-aggregation.md`.

Until a group has moved, its files still import `env` and `authGuard`: they read on first use, so the root builds with no variable set. The last group row deletes them, and `src/test/app.ts`.

## Test tiers

- `*.test.ts` is DB-free: `bun run --cwd apps/api test:unit` runs every one (a glob, `--parallel=4`), with placeholder `DATABASE_URL`/`API_SECRET`.
- `*.server.test.ts` needs Postgres: `bun test:api` runs the tier (`--parallel=4`). A file calls `const db = useServerDatabase()` (`src/test/server-database.ts`): its hooks take a database from `startTestDatabase` of `basalt-server/test` (one private cluster per run; `initdb` from `postgresql@18` or `PG_BIN_DIR`), load schema `usage` from the committed `src/test/fixtures/usage-schema.sql`, run `runMigrations` and drop the database after the file. A test's own `afterAll` that writes to `db` runs too late. Nothing touches a shared database. `scripts/gen-usage-fixture.sh` rebuilds the fixture from a usage-tracker checkout when one of its migrations changes the schema.
- `make check` and CI run both tiers; the workflow installs Postgres 18 for the second. `apps/api/bunfig.toml` holds the per-file coverage floor (a run in `apps/api` writes `coverage/`, git-ignored).
- Measured, the mini: fast tier (dashboard and API) 12 s, server tier 6 s (8.5 s with the host loaded; one database per file, started in each file's `beforeAll`). CI (hosted runner), 2 min 3 s per run against 1 min 26 s before the server tier: 29 s of it installs Postgres 18, `make check` with both tiers takes 65 s.

## The committed spec

`openapi.json` is the wire contract: `make check` fails on any byte it differs from the app, and on a listed status of a JSON route without a schema. It cannot see a status the spec does not list: add a new error status to the route's `response` map by hand. A route that answers a raw `Response` documents it in `detail.responses[…].content`.

## Further reference

Before changing anything below, Read the doc first: these sections moved out of this file verbatim.

- `bun db:sync` internals, a dropped or unused table: `docs/api/database.md`
- Running or adding API tests (`bun test:api` is the server tier): `docs/api/tests.md`
- OTel env vars, the native mini runtime, the production LaunchAgent: `docs/api/runtime.md`
- Usage quota, picker decisions, the models relay: `docs/api/usage-quota.md`
- Usage page: IU portal, flow: `docs/api/usage-iu-portal.md`
- Usage page: credit pace, router, demand: `docs/api/usage-pace.md`
- `/finance/*` (the `fin serve` relay): `docs/api/finance.md`
- `/paper/*` (the `paper` CLI through `hc exec`: scan, inbox, document index, print): `docs/api/paper.md`
- Line and Machines (ClickHouse reads): `docs/api/clickhouse-reads.md`
- `/mail/*` (the mail core's topics relay, and the owner-key-gated cleanup proxy): `docs/api/mail.md`
- Reading (Hardcover, homelab link) and Garmin: `docs/api/integrations.md`
- Google and M365 tokens, seeding, access control: `docs/api/google-m365.md`
- Route groups (ports, adapters, fakes, tests), read the group you change first: `docs/api/groups.md`
- Exempt spec paths (not in `openapi.json`, why): `docs/api/spec.md`
