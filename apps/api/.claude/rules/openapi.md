---
paths:
  - apps/api/**
---

# OpenAPI — Tags, Paths, and Detail Blocks

The Argo API is consumed by **two classes of clients**: the Argo dashboard (Eden Treaty, gets full TypeScript types) and **named machine callers** (`docs/consumers.md`), whose contract is the OpenAPI spec at `/openapi/json` (Scalar at `/openapi`). A removed route answers 410 from `src/routes/gone.ts` and is hidden from the spec. Treat every route's `detail` block as documentation for a stranger who has only the OpenAPI JSON.

## Discovery

- `GET /` — public root, returns `{ name, version, docs: { scalar, json }, auth, tags }`. Discovery starts here.
- `GET /openapi` — Scalar interactive UI.
- `GET /openapi/json` — raw spec.

## Tag taxonomy (enum — do not invent new tags)

Every route MUST use exactly one of these sixteen tags:

| Tag              | Belongs to it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Garmin Health`  | daily-metrics, recovery, training-load, fitness-direction, activities, weight-log, skinfold-log, user-profile, and all corresponding `*/summary` and `*/series` endpoints                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `Strength`       | workouts (sets are written with their workout), exercises, gym equipment config (`/gym`), and all `workouts/summary/*` analytics                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `WalkingPad`     | KingSmith treadmill sessions synced from the `king-smith-walkingpad-mac` Go daemon — closed-session upsert and read endpoints under `/walking-pad/*`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `Productivity`   | ticktick, calendar                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `M365`           | IU Microsoft 365 via the IU MCP server — Outlook calendar, mail, Teams (chats/channels/messages), OneDrive, OneNote                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `Usage Tracking` | local AI token/cost telemetry ingested from the usage-tracker (`/usage/*`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `Infrastructure` | uptime-kuma monitors                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `Astro & Marine` | night-photography go/no-go planning — `/astro/window` (deterministic per-night verdict), `/astro/sites` (candidate drive-to sites with their measured sky + terrain), `/astro/light-pollution` + `/astro/skyglow` (Lorenz atlas: zenith brightness, and the direction-resolved dome where the core sits), `/astro/tiles/lp/{year}/{z}/{x}/{y}.png` (the same atlas as a terrarium-encoded raster tile for the map), `/astro/horizon` (per-azimuth terrain skyline for an arbitrary coordinate, from the AWS terrarium DEM — the same ray-march `astro-sites.ts`'s committed `southHorizonDeg` uses, served live), `/astro/visibility` (the deterministic, weather-free annual visibility budget for a place — "is this spot worth the drive at all" rather than "is tonight worth it" — under three progressively honest gates, resolved via a committed site, a live DEM measurement, or flat only) |
| `Reading`        | Book reading vertical — Hardcover.app shelf (`GET /reading`), Hardcover sync (`POST /reading/sync`), unmatched review (`GET /reading/unmatched`), match confirm (`POST /reading/match`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `Finance`        | the encrypted finance vault — status, unlock/lock (human-only), sync and the read-only dashboard data under `/finance/*`, relayed to the loopback `fin serve` service; locked answers `423`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `Models`         | which model to use for what — Artificial Analysis intelligence, cost per task and speed per model and effort joined with the agw route table (`GET /models/efficiency`), relayed to the loopback modelpick server; 503 when it is down                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `Line`           | the home internet line — up/down/stale and last outage (`GET /line/now`), uptime and outages, probe loss and round-trip time per target, router sync rate and noise margin, speed tests (`/line/*`), read from linewatch's export in ClickStack's ClickHouse; 503 when it is unavailable                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `Machines`       | host and container metrics of every machine — overview and detail of CPU, memory, load, filesystems, disk IO, network and containers (`/machines/*`), read from the host agents in ClickStack's ClickHouse; 503 when it is unavailable                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `Paper`          | scanning, the scan inbox, the document index and printing (`/paper/*`) over the `paper` CLI on the mini; Argo keeps no copy, 503 when the herdr core or the CLI is unavailable                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `Mail`           | the owner's mail as ranked topics (`/mail/*`), a read-only relay to email-gateway                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `System`         | `/`, `/health`, `/oauth/*`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

If a new route doesn't fit one of these, **expand the taxonomy in this file first**, in lockstep with **both** `tags:` arrays in `src/app.ts` — the `documentation.tags` objects handed to the openapi plugin, and the hardcoded `tags` string list in the `/` discovery route. Free-form tags break the agent contract.

(Routes mount in `src/app.ts`, not `src/index.ts` — `index.ts` only boots the listener.)

## Path conventions

- **No trailing slashes.** Use `.get('', handler)` (empty string), never `.get('/', handler)`. Elysia's prefix already provides the leading slash; `.get('/')` produces `/prefix/` which is inconsistent with `/prefix/{id}`.
- **Path params: camelCase.** `{exerciseId}`, `{channelId}`, `{projectId}` — never `{exercise_id}`.
- **Query params: camelCase.** `dateFrom`, `dateTo`, `displayOrder`, `sortDir`, `workoutId` — never `date_from`.
- **Collections plural.** `/workouts`, `/exercises`, `/ticktick/projects`, `/ticktick/tasks` — never `/ticktick/project/{id}` for a nested resource.
- **Action subroutes are fine** (`/daily-metrics/refresh`, `/reading/sync`) — a personal API isn't strict REST.
- **Cross-domain analytics live at the top level**, not nested. `/recovery`, `/training-load`, `/fitness-direction` — not `/daily-metrics/recovery`. Daily metrics are the _input_ to recovery, but recovery is its own domain.

## Required fields on every `detail` block

```ts
.get('/endpoint', handler, {
  query: QuerySchema,
  response: ResponseSchema,
  detail: {
    tags: ['Garmin Health'],         // MUST be from the enum above
    summary: 'One-line imperative',   // MUST be present (shown in Scalar sidebar)
    description: '...',                // MUST be present (1–3 sentences, see below)
    security: [{ BearerAuth: [] }],    // MUST be present except /, /health, /oauth/*
  },
})
```

### Response schemas

Every JSON route has a schema for each status it answers on purpose (200 and its own error statuses; not the guard's 401 or a validation 422). A schema describes what the handler returns today and nothing stricter: it is validated at run time (`elysia-zod.md`). After any route, schema, tag or description change run `make spec` and commit `apps/api/openapi.json`; `make check` compares it by bytes (`apps/api/AGENTS.md` §The committed spec).

### Description quality bar

The description is what an AI agent reads to decide whether to call this endpoint. It MUST cover:

1. **What it returns** — shape and semantics (e.g. "rolling 7-day HRV trend with deviation from baseline", not just "HRV data").
2. **Parameter semantics** — when does `dateFrom`/`dateTo` differ from `window`? What does `sort=date` mean for activities?
3. **When to use this vs. an alternative** — e.g. `/daily-metrics/summary` (current snapshot) vs. `/daily-metrics/series` (time series). Mention sibling endpoints by name so the agent can pivot.

Bad: `"Returns daily metrics."`
Good: `"Returns the latest day's Garmin metrics (HRV, resting HR, sleep score, stress, body battery) plus 7-day baseline deviations. Use this for an at-a-glance current snapshot; for time series across a date range use /daily-metrics/series."`

## Plugin config

```ts
import { openapi } from '@elysiajs/openapi'
import { z } from 'zod'

app.use(openapi({
  mapJsonSchema: { zod: z.toJSONSchema },     // required for Zod v4
  documentation: {
    info: { ... },
    servers: [...],
    components: { securitySchemes: { BearerAuth: { type: 'http', scheme: 'bearer' } } },
    tags: [
      { name: 'Garmin Health',  description: '...' },
      { name: 'Strength',       description: '...' },
      { name: 'Productivity',   description: '...' },
      { name: 'M365',           description: '...' },
      { name: 'Infrastructure', description: '...' },
      { name: 'System',         description: '...' },
    ],
  },
}))
```

The `tags` array in `documentation` must mirror this file's taxonomy exactly. Tag descriptions in `src/index.ts` explain the group to agents; route descriptions explain the operation.

## Safety net: Eden Treaty catches dashboard breakage

The dashboard imports `type App = typeof app` (apps/dashboard/src/lib/eden.ts), so path, param, and query renames surface as TypeScript errors in dashboard query files. **Always run `bun run --cwd apps/dashboard typecheck` after touching route shapes.** If TS is clean, the dashboard is fixed.

## Cross-references

- `elysia-zod.md` — Zod v4 + `@elysiajs/openapi` constraints (e.g. `z.enum` over `z.union` of literals, `z.coerce.number()` for query params)
- `routes.md` — pagination shape, summary endpoints, response codes, transactions
