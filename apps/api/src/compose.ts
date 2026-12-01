import { createClickHouse } from './clients/clickhouse.js'
import { UptimeKumaClient } from './clients/uptime-kuma.js'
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

  const uptimeKuma = new UptimeKumaClient({
    url: config.UPTIME_KUMA_URL,
    username: config.UPTIME_KUMA_USERNAME,
    password: config.UPTIME_KUMA_PASSWORD,
  })

  const deps: AppDeps = {
    config,
    db: database.db,
    clock: () => new Date(),
    log,
    telemetry,
    clickhouse: createClickHouse({
      url: config.CLICKHOUSE_URL,
      user: config.CLICKHOUSE_USER,
      password: config.CLICKHOUSE_PASSWORD,
    }),
    uptime: uptimeKuma,
  }

  let stopCrons: (() => void) | undefined
  return {
    deps,
    jobs: {
      start() {
        stopCrons = startCronJobs(deps)
        uptimeKuma.start()
      },
      stopCrons: () => stopCrons?.(),
      stopUptimeKuma: () => uptimeKuma.stop(),
    },
    release: { closeDatabase: () => database.client.end({ timeout: 3 }) },
  }
}
