import { createLifecycle, drainListener } from 'basalt-server/lifecycle'
import { startTelemetry } from 'basalt-server/telemetry'
import { createApp } from './app.js'
import type { App } from './app.types.js'
import { composeApi } from './compose.js'
import { runMigrations } from './db/index.js'
import { parseEnv, type Config } from './env.js'
import { parseOtlpHeaders } from './otlp-headers.js'
import { createDashboardHandler } from './serve-dashboard.js'

export type { App }
export type { HorizonResponse, VisibilityResponse } from './routes/astro.js'

// The first line: basalt-server owns the signals, a failed boot step (exit 1) and `/health`. The boot order below is
// fixed: environment, telemetry, migration, composition, listen, jobs.
const lifecycle = createLifecycle({ version: process.env['GIT_SHA'] })

// The one read of the process environment.
const config = await lifecycle.boot('environment', () => parseEnv(process.env))

const telemetry = await lifecycle.boot('telemetry', () =>
  startTelemetry({
    serviceName: config.OTEL_SERVICE_NAME,
    namespace: 'argo',
    appEnv: config.APP_ENV,
    gitSha: config.GIT_SHA,
    hostName: config.OTEL_HOST_NAME,
    endpoint: config.OTEL_EXPORTER_OTLP_ENDPOINT,
    headers: Object.fromEntries(parseOtlpHeaders(config.OTEL_EXPORTER_OTLP_HEADERS)),
  }),
)

const listenOptions = {
  port: config.PORT,
  hostname: config.HOST,
  // idleTimeout (seconds, Bun max 255) raised from the 10s default so a slow
  // upstream (a long-reasoning completion that holds the socket open with no bytes)
  // isn't dropped mid-flight.
  idleTimeout: 255,
  // Backstop below Bun's 128 MB default: the largest legitimate body is a 1 MB snapshot (MAX_SNAPSHOT_BYTES).
  // Bun rejects an over-limit request before any Elysia handler runs (bare 413, no JSON body).
  maxRequestBodySize: 8 * 1024 * 1024,
}

function listen(app: App, serverConfig: Config) {
  if (serverConfig.DASHBOARD_DIR) {
    // Native runtime: one process serves the SPA, `/api/*` and the OTLP relay (see serve-dashboard.ts).
    app.compile()
    return Bun.serve({
      ...listenOptions,
      fetch: createDashboardHandler(app, {
        dir: serverConfig.DASHBOARD_DIR,
        otlpEndpoint: serverConfig.OTEL_EXPORTER_OTLP_ENDPOINT,
        otlpHeaders: serverConfig.OTEL_EXPORTER_OTLP_HEADERS,
      }),
    })
  }
  app.listen(listenOptions)
  if (!app.server) throw new Error('the listener did not start')
  return app.server
}

await lifecycle.boot('migrations', () => runMigrations(config.DATABASE_URL))
const api = await lifecycle.boot('composition', () =>
  composeApi(config, { health: lifecycle.health }),
)
const server = await lifecycle.boot('listener', () => listen(createApp(api.deps), config))
await lifecycle.boot('schedules', () => api.jobs.start())

// The drain, in this order: no new tick, the requests in flight, what composition opened, the telemetry last so that
// the spans and logs of all of it are sent. The lifecycle gives it 20 s; the plist's ExitTimeOut is 30 s.
lifecycle.onDrain('schedules', async () => {
  api.jobs.stopCrons()
  await api.jobs.stopUptimeKuma()
})
lifecycle.onDrain('listener', () => drainListener(server))
lifecycle.onDrain('database', () => api.release.closeDatabase())
lifecycle.onDrain('telemetry', () => telemetry.shutdown())

// eslint-disable-next-line no-console
console.log(`api running on port ${config.PORT}`)
