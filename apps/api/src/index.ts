import { createApp } from './app.js'
import type { App } from './app.types.js'
import { composeApi } from './compose.js'
import { runMigrations } from './db/index.js'
import { parseEnv } from './env.js'
import { bootOrExit, createShutdown } from './lib/lifecycle.js'
import { createDashboardHandler } from './serve-dashboard.js'
import { log, startTelemetry } from './telemetry.js'

export type { App }
export type { HorizonResponse, VisibilityResponse } from './routes/astro.js'

// The one read of the process environment. The order below is fixed: environment, telemetry, migration,
// composition, listen, jobs.
const config = parseEnv(process.env)
const telemetry = startTelemetry(config)

// At run time a rejected promise nobody awaits must not take the process down (launchd would crash-loop it).
// A failed boot is not covered by this: `bootOrExit` ends the process.
process.on('unhandledRejection', (reason) => log.error('unhandled rejection', reason))
process.on('uncaughtException', (err) => log.error('uncaught exception', err))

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

function listen(app: App) {
  if (config.DASHBOARD_DIR) {
    // Native runtime: one process serves the SPA, `/api/*` and the OTLP relay (see serve-dashboard.ts).
    app.compile()
    return Bun.serve({
      ...listenOptions,
      fetch: createDashboardHandler(app, {
        dir: config.DASHBOARD_DIR,
        otlpEndpoint: config.OTEL_EXPORTER_OTLP_ENDPOINT,
        otlpHeaders: config.OTEL_EXPORTER_OTLP_HEADERS,
      }),
    })
  }
  app.listen(listenOptions)
  if (!app.server) throw new Error('the listener did not start')
  return app.server
}

const booted = await bootOrExit(
  async () => {
    await runMigrations(config.DATABASE_URL)
    const api = composeApi(config, { telemetry: telemetry.traces })
    const server = listen(createApp(api.deps))
    api.jobs.start()
    return { server, api }
  },
  { flushTelemetry: telemetry.flush, exit: (code) => process.exit(code), log },
)

if (booted) {
  // eslint-disable-next-line no-console
  console.log(`api running on port ${config.PORT}`)

  const shutdown = createShutdown({
    server: booted.server,
    stopCrons: booted.api.jobs.stopCrons,
    stopUptimeKuma: booted.api.jobs.stopUptimeKuma,
    flushTelemetry: telemetry.flush,
    closeDatabase: booted.api.release.closeDatabase,
    exit: (code) => process.exit(code),
    log,
  })
  process.on('SIGINT', () => void shutdown('SIGINT'))
  process.on('SIGTERM', () => void shutdown('SIGTERM'))
}
