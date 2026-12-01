import { uptimeKumaClient } from './clients/uptime-kuma.js'
import { startCronJobs } from './cron/index.js'
import { createDb, adoptDatabase } from './db/index.js'
import type { Config } from './env.js'
import type { AppDeps } from './ports/deps.js'
import { log, type TelemetryConfig } from './telemetry.js'

/**
 * Builds the real adapters: the deps of `createApp`, the background jobs (started by index.ts once the
 * listener is up) and what to release at shutdown. A group adds one line to `deps` for its ports.
 */
export function composeApi(config: Config, { telemetry }: { telemetry: TelemetryConfig }) {
  const database = createDb(config.DATABASE_URL)
  adoptDatabase(database)

  const deps: AppDeps = {
    config,
    db: database.db,
    clock: () => new Date(),
    log,
    telemetry,
  }

  let stopCrons: (() => void) | undefined
  return {
    deps,
    jobs: {
      start() {
        stopCrons = startCronJobs(deps)
        uptimeKumaClient.start()
      },
      stopCrons: () => stopCrons?.(),
      stopUptimeKuma: () => uptimeKumaClient.stop(),
    },
    release: { closeDatabase: () => database.client.end({ timeout: 3 }) },
  }
}
