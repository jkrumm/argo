import { env } from './env.js'
import { registerCronJobs, stopCronJobs } from './cron/index.js'
import { uptimeKumaClient } from './clients/uptime-kuma.js'
import { client, runMigrations } from './db/index.js'
import { app, type App } from './app.js'
import { createDashboardHandler } from './serve-dashboard.js'
import { bootOrExit, createShutdown } from './lib/lifecycle.js'
import { flushTelemetry, log } from './telemetry.js'

export { app }
export type { App }
export type { HorizonResponse, VisibilityResponse } from './routes/astro.js'

// At run time a rejected promise nobody awaits must not take the process down (launchd would crash-loop it).
// A failed boot is not covered by this: `bootOrExit` ends the process.
process.on('unhandledRejection', (reason) => log.error('unhandled rejection', reason))
process.on('uncaughtException', (err) => log.error('uncaught exception', err))

const listenOptions = {
  port: env.PORT,
  hostname: env.HOST,
  // idleTimeout (seconds, Bun max 255) raised from the 10s default so a slow
  // upstream (a long-reasoning completion that holds the socket open with no bytes)
  // isn't dropped mid-flight.
  idleTimeout: 255,
  // Backstop below Bun's 128 MB default: the largest legitimate body is a 1 MB snapshot (MAX_SNAPSHOT_BYTES).
  // Bun rejects an over-limit request before any Elysia handler runs (bare 413, no JSON body).
  maxRequestBodySize: 8 * 1024 * 1024,
}

function listen() {
  if (env.DASHBOARD_DIR) {
    // Native runtime: one process serves the SPA, `/api/*` and the OTLP relay (see serve-dashboard.ts).
    app.compile()
    return Bun.serve({
      ...listenOptions,
      fetch: createDashboardHandler(app, {
        dir: env.DASHBOARD_DIR,
        otlpEndpoint: env.OTEL_EXPORTER_OTLP_ENDPOINT,
        otlpHeaders: env.OTEL_EXPORTER_OTLP_HEADERS,
      }),
    })
  }
  app.listen(listenOptions)
  if (!app.server) throw new Error('the listener did not start')
  return app.server
}

const server = await bootOrExit(
  async () => {
    await runMigrations()
    const listening = listen()
    registerCronJobs()
    uptimeKumaClient.start()
    return listening
  },
  { flushTelemetry, exit: (code) => process.exit(code), log },
)

if (server) {
  // eslint-disable-next-line no-console
  console.log(`api running on port ${env.PORT}`)

  const shutdown = createShutdown({
    server,
    stopCrons: stopCronJobs,
    stopUptimeKuma: () => uptimeKumaClient.stop(),
    flushTelemetry,
    closeDatabase: () => client.end({ timeout: 3 }),
    exit: (code) => process.exit(code),
    log,
  })
  process.on('SIGINT', () => void shutdown('SIGINT'))
  process.on('SIGTERM', () => void shutdown('SIGTERM'))
}
