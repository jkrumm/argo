import { trace, SpanStatusCode } from '@opentelemetry/api'
import { Elysia } from 'elysia'
import { z } from 'zod'
import { opentelemetry } from '@elysiajs/opentelemetry'
import { openapi } from '@elysiajs/openapi'
import { cors } from '@elysiajs/cors'
import { telemetryConfig } from './telemetry.js'
import { healthRoute } from './routes/health.js'
import { ticktickRoutes } from './routes/ticktick.js'
import { uptimeKumaRoutes } from './routes/uptime-kuma.js'
import { oauthRoutes } from './routes/oauth.js'
import { calendarRoutes } from './routes/calendar.js'
import { m365Routes } from './routes/m365.js'
import { astroRoutes } from './routes/astro.js'
import { workoutRoutes } from './routes/workouts.js'
import { strengthRoutes } from './routes/strength.js'
import { exerciseRoutes } from './routes/exercises.js'
import { dailyMetricsRoutes } from './routes/daily-metrics.js'
import { recoveryRoutes } from './routes/recovery.js'
import { trainingLoadRoutes } from './routes/training-load.js'
import { fitnessDirectionRoutes } from './routes/fitness-direction.js'
import { activitiesRoutes } from './routes/activities.js'
import { weightLogRoutes } from './routes/weight-log.js'
import { skinfoldLogRoutes } from './routes/skinfold-log.js'
import { walkingPadRoutes } from './routes/walking-pad.js'
import { usageRoutes } from './routes/usage.js'
import { readingRoutes } from './routes/reading.js'
import { userProfileRoutes } from './routes/user-profile.js'
import { gymRoutes } from './routes/gym.js'
import { workoutDraftRoutes } from './routes/workout-draft.js'
import { financeRoutes } from './routes/finance.js'
import { modelsRoutes } from './routes/models.js'
import { lineRoutes } from './routes/line.js'
import { machinesRoutes } from './routes/machines.js'
import { paperRoutes } from './routes/paper.js'
import { mailRoutes } from './routes/mail.js'
import { goneRoutes } from './routes/gone.js'
import { authGuard } from './lib/auth-guard.js'
import { shouldTraceRequest } from './lib/trace-filter.js'
import { captureResponseStatus, noteErrorStatus } from './lib/server-span-status.js'

/**
 * Builds the fully composed Elysia app — every plugin, the discovery route,
 * and all 34 domain routes, in the exact order production runs them. Does
 * NOT listen and has no other side effects, so it's safe to import and call
 * `.handle()` against in a test without migrating a database or opening a
 * port. `index.ts` is the entrypoint: it builds once (`export const app`
 * below), then runs migrations, listens, and wires cron/uptime/signal
 * handling around it.
 */
export function buildApp() {
  return (
    new Elysia()
      // Before the opentelemetry plugin, so it runs inside it (see captureResponseStatus).
      .wrap(captureResponseStatus)
      .use(
        opentelemetry({
          ...telemetryConfig,
          checkIfShouldTrace: shouldTraceRequest,
        }),
      )
      .onError(({ error, request, set }) => {
        noteErrorStatus(request, error, set.status)
        const span = trace.getActiveSpan()
        if (span) {
          span.recordException(error as Error)
          span.setStatus({ code: SpanStatusCode.ERROR, message: String(error) })
        }
      })
      .use(
        cors({
          origin: ['https://argo.jkrumm.com', 'https://argo.test', 'http://localhost:7715'],
          // W3C trace context headers must be allowed so distributed tracing
          // survives the browser→API hop (HyperDX injects traceparent on fetch).
          allowedHeaders: ['Authorization', 'Content-Type', 'traceparent', 'tracestate', 'baggage'],
        }),
      )
      .use(
        openapi({
          mapJsonSchema: { zod: z.toJSONSchema },
          documentation: {
            info: {
              title: 'Argo API',
              version: '1.0.0',
              description:
                'Argo is the analysis app of Johannes Krumm: this API computes and serves what the Argo dashboard shows (health, training, usage, finance, home and machine data). A few named machine callers use single routes (listed in docs/consumers.md of the argo repo); it is not a general backend for agents. Start at `GET /` for discovery. All routes except `/`, `/health`, and `/oauth/*` require `Authorization: Bearer <API_SECRET>`. Served under the `/api` prefix on `argo.jkrumm.com`. Removed routes answer 410 Gone and are not in this spec.',
            },
            servers: [
              { url: 'https://argo.jkrumm.com/api', description: 'Argo (Mac mini, tailnet only)' },
            ],
            components: {
              securitySchemes: {
                BearerAuth: { type: 'http', scheme: 'bearer' },
              },
            },
            tags: [
              {
                name: 'Garmin Health',
                description:
                  'Daily Garmin metrics (HRV, sleep, stress, resting HR), recovery score, training load (ACWR), fitness direction, activity sessions, body-weight log, manual skinfold-caliper measurements, and user profile. Powers the Garmin Health dashboard page.',
              },
              {
                name: 'Strength',
                description:
                  'Strength training: workouts CRUD (sets are written with their workout), exercise catalog, and analytics under /workouts/summary/* (e1RM, volume, ACWR, PRs, readiness, alignment, deload signal). Powers the Strength Tracker dashboard page.',
              },
              {
                name: 'Productivity',
                description:
                  'TickTick projects and project data, task create, update, complete and delete, and Google Calendar events.',
              },
              {
                name: 'M365',
                description:
                  'IU Microsoft 365 surface — proxied through the IU MCP server (Microsoft Graph wrapper covering Outlook calendar, mail, Teams chats/channels). The MCP server exposes ~270 Graph operations behind 3 meta-tools (search-tools, get-tool-schema, execute-tool); curated read-only REST endpoints will be added incrementally as use cases land. Tokens are installed via the laptop bootstrap script (`bun m365:auth*`) which POSTs to /m365/seed — see apps/api/AGENTS.md.',
              },
              {
                name: 'WalkingPad',
                description:
                  'KingSmith under-desk treadmill sessions. The local Go daemon `king-smith-walkingpad-mac` records per-second samples in its own SQLite, then POSTs each closed session to /walking-pad/sessions (idempotent on `uuid`). Argo only stores closed-session totals — per-second samples stay on the daemon. Use /walking-pad/sessions to list raw rows and /walking-pad/sessions/summary for windowed totals (steps, distance, duration, kcal).',
              },
              {
                name: 'Usage Tracking',
                description:
                  'Local AI token/cost telemetry. Read-only here: usage-tracker and agw write the shared `usage` schema directly, Argo has no ingest endpoint.',
              },
              {
                name: 'Infrastructure',
                description:
                  'Self-hosted ops: the UptimeKuma monitor snapshot (`GET /uptime-kuma/monitors`).',
              },
              {
                name: 'Astro & Marine',
                description:
                  'Go/no-go planning for night photography, for a given place and the next N nights. The surf (`/marine/*`) routes are removed. `/astro/window` scores each night deterministically — galactic-core altitude, astronomical darkness and moon are computed from an ephemeris, never from a model — and returns a verdict plus the named reasons a night is out. `/astro/sites` lists the candidate drive-to sites with their measured sky and terrain — zenith brightness, the brightness where the core actually sits, and the southern terrain horizon. `/astro/light-pollution` and `/astro/skyglow` add the measured half from the Lorenz light-pollution atlas: zenith brightness for a coordinate, and the direction-resolved skyglow rose plus the sky brightness where the galactic core actually sits. `/astro/tiles/lp/{year}/{z}/{x}/{y}.png` serves the same atlas as a terrarium-encoded raster tile for the dashboard map. Weather comes from Open-Meteo DWD-ICON (cloud by layer) and 7Timer (atmospheric transparency); attribution is required and returned in the payload. Ask this whenever the question is "is tonight (or this week) worth going out for".',
              },
              {
                name: 'Reading',
                description:
                  'Books: shelf and metadata synced daily from Hardcover.app, reading statistics pulled by Argo from the homelab. `GET /reading` returns the shelf with a summary, `GET /reading/unmatched` + `POST /reading/match` confirm a matched book, `POST /reading/sync` runs the Hardcover sync.',
              },
              {
                name: 'Finance',
                description:
                  "Johannes's encrypted finance vault (bank transactions, categories, recurring costs, net worth, tax tags), relayed to the loopback `fin serve` service on the mini. The vault is LOCKED by default and only a human can unlock it (the key never passes through an agent): every data call answers 423 while locked, so read `GET /finance/status` first and, if locked, tell the user to unlock it in the Argo dashboard under /finance — never ask for or handle the key. Unlocked, `GET /finance/api/*` serves read-only views (amounts in integer cents, months YYYY-MM), `POST /finance/sync` starts a bank sync, `POST /finance/lock` closes the vault. The vault re-locks itself after 30 idle minutes. Status codes and bodies are the service's own: 423 locked, 401 wrong key, 429 unlock throttled, 409 sync already running, 503 service down.",
              },
              {
                name: 'Models',
                description:
                  'Which model to use for what: Artificial Analysis intelligence, cost per task and speed per model and reasoning effort, joined with the agent-workflows route table and IU access, relayed from the loopback modelpick server on the mini. `GET /models/efficiency` is the one read; tokens and time per task in it are estimates. 503 when modelpick is down.',
              },
              {
                name: 'Line',
                description:
                  "The home internet line's history from linewatch's export in ClickStack's ClickHouse: `GET /line/now` (up / down / stale, last outage, newest router and speed-test reading), `/line/uptime`, `/line/latency` (loss and round-trip time per probe target), `/line/router` (sync rate, noise margin) and `/line/speedtests`, each over a `window` of 24h, 7d, 30d or 90d. 503 when ClickHouse is unavailable.",
              },
              {
                name: 'Machines',
                description:
                  "Host and container metrics of every machine from the host agents in ClickStack's ClickHouse: `GET /machines/overview` (one entry per machine that reported in the last 24 h: reporting or silent, newest CPU, memory, load, fullest filesystem and network rate, a series over the range) and `GET /machines/detail?host=` (CPU, memory, disk IO, network, filesystems and top containers), each over a `range` of 1h, 24h, 7d or 30d. A machine with no sample for 10 minutes is silent, its values null. 503 when ClickHouse is unavailable.",
              },
              {
                name: 'Paper',
                description:
                  "Scanning, the scan inbox, the document index and printing, over the `paper` CLI on the mini (nothing is stored in Argo). `/paper/scan/*`: status with progress and the pending scan's page thumbnails, a pre-flight check, start (only when a person asked for a scan), submit and discard. `/paper/inbox`: files waiting and held for review with the pipeline's reason and proposal, and `POST /paper/inbox/{name}/decide` (single, split, kind, issuer, date, title, object). `/paper/docs`: the filed-document index with filters, one document, its original PDF and its extracted text. `/paper/*/print`, `/paper/print/*`: print a document or an inbox file (only when a person asked), printer state, one job, cancel. Document contents are private. Errors: 404 unknown id, 409 the CLI refused (message says why), 502 unreadable answer, 503 paper or its host core unavailable, 504 no answer in time.",
              },
              {
                name: 'Mail',
                description:
                  "The owner's mail as ranked topics (one matter across subjects and senders), relayed read-only from email-gateway: `GET /mail/topics` (importance 1 and above unless `minImportance=0`, `needsMe`, `state`) and `GET /mail/topics/{id}` (the messages oldest first, each with a one-line summary and a link to the original; no bodies). Mail is private. 503 with a short `reason` when the gateway cannot be read.",
              },
              {
                name: 'System',
                description:
                  'Discovery, health and auth plumbing: `/` (API discovery), `/health` (liveness), `/oauth/google/*` (Google auth dance for Calendar). M365 tokens are installed via the laptop bootstrap script — see POST /m365/seed.',
              },
            ],
          },
        }),
      )
      .get(
        '/',
        () => ({
          name: 'Argo API',
          version: '1.0.0',
          description:
            'Argo, the analysis app of Johannes Krumm: the API behind the Argo dashboard, with a few named machine callers. Health and training (Garmin Health, Strength, WalkingPad), usage, finance, line and machine analysis, plus the calendar, TickTick, M365, reading, paper and astro surfaces. See docs for the full surface.',
          docs: {
            scalar: '/openapi',
            json: '/openapi/json',
          },
          auth: {
            scheme: 'Bearer',
            header: 'Authorization: Bearer <API_SECRET>',
            public: [
              'GET /',
              'GET /health',
              'GET /oauth/google/init',
              'GET /oauth/google/callback',
            ],
          },
          tags: [
            'Garmin Health',
            'Strength',
            'Productivity',
            'M365',
            'WalkingPad',
            'Usage Tracking',
            'Infrastructure',
            'Astro & Marine',
            'Reading',
            'Finance',
            'Models',
            'Line',
            'Machines',
            'Paper',
            'Mail',
            'System',
          ],
        }),
        {
          response: z.object({
            name: z.string(),
            version: z.string(),
            description: z.string(),
            docs: z.object({
              scalar: z.string().describe('Interactive OpenAPI UI'),
              json: z.string().describe('Raw OpenAPI 3.0 JSON spec'),
            }),
            auth: z.object({
              scheme: z.string(),
              header: z.string(),
              public: z.array(z.string()).describe('Paths that do not require Bearer auth'),
            }),
            tags: z.array(z.string()).describe('Top-level tag taxonomy used in the OpenAPI spec'),
          }),
          detail: {
            tags: ['System'],
            summary: 'API discovery — start here',
            description:
              'Public root endpoint. Returns the API name, version, where to find the OpenAPI spec (Scalar UI + raw JSON), auth scheme, and the list of OpenAPI tag groups. A caller starts here, then reads /openapi/json for the full surface.',
          },
        },
      )
      .use(healthRoute)
      .use(oauthRoutes)
      // Everything below this line is auth-gated by authGuard. This ordering
      // is load-bearing — moving a route above this .use() would expose it
      // without Bearer auth — and is asserted by a test that imports
      // buildApp() and checks a domain route 401s without a token. Do not
      // reorder casually.
      .use(authGuard)
      .use(goneRoutes)
      .use(ticktickRoutes)
      .use(uptimeKumaRoutes)
      .use(calendarRoutes)
      .use(m365Routes)
      .use(astroRoutes)
      .use(exerciseRoutes)
      .use(workoutRoutes)
      .use(strengthRoutes)
      .use(dailyMetricsRoutes)
      .use(recoveryRoutes)
      .use(trainingLoadRoutes)
      .use(fitnessDirectionRoutes)
      .use(activitiesRoutes)
      .use(weightLogRoutes)
      .use(skinfoldLogRoutes)
      .use(userProfileRoutes)
      .use(gymRoutes)
      .use(workoutDraftRoutes)
      .use(walkingPadRoutes)
      .use(usageRoutes)
      .use(readingRoutes)
      .use(financeRoutes)
      .use(modelsRoutes)
      .use(lineRoutes)
      .use(machinesRoutes)
      .use(paperRoutes)
      .use(mailRoutes)
  )
}

export const app = buildApp()

export type App = typeof app
