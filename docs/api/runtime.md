# API runtime and observability

Moved from `apps/api/AGENTS.md`. Read before changing OTel setup, env vars, the native mini runtime or the production LaunchAgent.

## Observability

OpenTelemetry traces, logs and metrics ship to ClickStack through `basalt-server/telemetry`: `startTelemetry` in `src/index.ts` builds the SDK, the exporters and the resource and registers the global providers (the boot order and the drain: `MIGRATING.md` of basalt-server). `src/telemetry.ts` holds what the server records with: `tracer` and a structured `log` helper. Inbound requests get one server span from `src/lib/request-span.ts` (`{METHOD} {route template}`, with `http.request.method`, `http.route` and `http.response.status_code`; no header, body, cookie, query or path value; none for the prefixes of `lib/trace-filter.ts`); it stands in for `requestSpan` of `basalt-server/elysia` until the Elysia 2 move (row be-argo-e2). Outgoing fetch must go through `src/lib/traced-fetch.ts` (`url.full` carries no query); Drizzle is instrumented in `src/db/index.ts` via `@kubiks/otel-drizzle`. Cron ticks start a root span (`trace.deleteSpan(context.active())`) so they don't chain into one giant trace.

See `.claude/rules/observability.md` for the full pattern — when to add manual spans, the CORS allowlist for W3C propagation, cron naming convention, and the verification checklist.

### Env vars

```bash
OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318  # base URL — SDK appends /v1/traces and /v1/logs
OTEL_SERVICE_NAME=argo-api                         # service.name resource attribute
APP_ENV=dev                                        # prod or dev: deployment.environment.name (the mini's plist sets prod; prod needs GIT_SHA to be a commit)
GIT_SHA=unknown                                    # the build: service.version is its first 7 characters, /health answers it as version
OTEL_HOST_NAME=                                    # optional; host.name (the mini's plist sets `mini`, dev leaves it unset)
```

Resource attributes (`startTelemetry`, contract vps `docs/observability.md`): `service.name`, `service.namespace=argo`, `service.version`, `deployment.environment.name` (`APP_ENV`) and `host.name`. The process also exports one metric, `process.uptime`, every 60 s.

Logs: the registry expects argo-api logs, so the cron jobs' run lines (start, done, failures) go through `log.*` from `telemetry.ts`, inside the tick's span (a TraceId on each run line; vps `make telemetry-lint` holds `untraced-logs` to 5 % for argo-api). Boot-time lines (cron registered, `api running`) stay on `console` because no span is active at boot.

All env vars are validated at startup via Zod in `src/env.ts`. Missing required vars cause a fail-fast error on boot.

## Native runtime (mini)

One Bun process on `127.0.0.1:7737` behind a path-agnostic reverse proxy (tailscale serve / Caddy). Env: `HOST` (listen address; unset it is `127.0.0.1` when `DASHBOARD_DIR` is set and `0.0.0.0` otherwise, an explicit value wins), `DASHBOARD_DIR` (built SPA directory; empty = feature off, API at the root as on Docker), `CRONS_ENABLED` (`true`/`false` strings only, default `true`; `false` skips `startCronJobs()`, `uptimeKumaClient.start()` stays on). Crons are off on the mini until the cutover wave. Outgoing OTLP auth: `src/index.ts` hands `OTEL_EXPORTER_OTLP_HEADERS` (`authorization=<ingestion key>`) to `startTelemetry` through `parseOtlpHeaders` of `basalt-server/telemetry`, which throws on a malformed entry (the boot fails, naming the entry); the relay below sends the same.

With `DASHBOARD_DIR` set, `index.ts` serves through `Bun.serve` with `createDashboardHandler` (`src/serve-dashboard.ts`) instead of `app.listen`; same `idleTimeout` 255 and 8 MB body cap. `index.ts` builds the app with `createApp(deps)` after the migration; the `App` type comes from `src/app.types.ts`. The handler does what nginx + Traefik did:

- `/api` and `/api/*` go to `app.handle` with the prefix stripped (`/api/health` is `/health`; routing, auth and tracing see the stripped path). The API's own 404s stay 404s, never the SPA. Paths outside `/api` are not API routes (root `/health` is the SPA fallback).
- `POST /v1/traces` and `POST /v1/logs` are relayed to `${OTEL_EXPORTER_OTLP_ENDPOINT}/v1/…` (method, body, `content-type`, `content-encoding`; the upstream credential is the process's own `OTEL_EXPORTER_OTLP_HEADERS`, a client `authorization` is dropped, never forwarded); upstream status returned (null-body statuses 204/205/304 passed through bodiless), 502 on network failure or upstream timeout, 408 when the client's body read outruns the deadline (one 10 s deadline covers body read and upstream call), no retry; body capped at 2 MB (413, checked on `content-length` and while reading); a failure logs one stderr line per path per minute (error class only). Other methods and `/v1/*` GETs are 404.
- GET/HEAD for a file under `DASHBOARD_DIR`: `/assets/*` is `public, max-age=31536000, immutable`; `index.html`, `sw.js`, `registerSW.js`, `site.webmanifest`, `workbox-*.js` are `no-cache`; the rest `public, max-age=3600`. Any other extension-less GET/HEAD falls back to `index.html` (`no-cache`); a missing file with an extension, and any non-GET/HEAD, is 404.
- Traversal (`..`, encoded `%2e%2e`/`%2f`, absolute paths, NUL, bad escapes) is resolved against the directory and answered 404 when it leaves it. Files are served only when their `realpath` stays inside the real directory, so a symlink pointing out of it is 404.

Tests: `src/serve-dashboard.test.ts` (runs the real `app`, no database), `src/env.test.ts`.

## Boot and shutdown

`src/index.ts` boots through `createLifecycle` of `basalt-server/lifecycle`: environment, telemetry, migrations, composition, listener, schedules, each a boot step. A step that throws prints `boot failed at "<name>"` and exits 1 (launchd and `make deploy` see it); an unhandled rejection or uncaught exception drains and exits 1, for launchd to restart. On SIGTERM or SIGINT `/health` answers 503 `draining` and the drain runs in order: the cron jobs and the Uptime Kuma client stop, the listener waits for the requests in flight (`drainListener`), the Postgres pool closes, the telemetry is sent last, exit 0; a step still running at 20 s ends the process with 1, under the plist's ExitTimeOut of 30 s. A cron tick that is already running is not waited for.

## Production (the Mac mini)

The API runs as the LaunchAgent `com.jkrumm.argo` on `127.0.0.1:7737`; `make deploy` from the repo root ships `origin/master`
(see the root `AGENTS.md` §Deploy). Nothing runs on the VPS any more.
