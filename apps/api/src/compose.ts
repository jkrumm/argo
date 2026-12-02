import { createAstroSources } from './clients/astro-sources.js'
import { createClickHouse } from './clients/clickhouse.js'
import { createGarminClient } from './clients/garmin.js'
import { createMailCore } from './clients/mail-core.js'
import { createGarminSync } from './cron/garmin-sync.js'
import { createFinanceService } from './clients/finance-service.js'
import { createModelPick } from './clients/modelpick.js'
import { UptimeKumaClient } from './clients/uptime-kuma.js'
import { createStrengthStores } from './adapters/strength-postgres.js'
import { startCronJobs } from './cron/index.js'
import { createProductivityPorts } from './clients/productivity.js'
import { createUsageSource } from './adapters/usage-source.js'
import { createDb, adoptDatabase } from './db/index.js'
import { createLiveSnapshotStore } from './lib/walking-pad-live.js'
import { createWalkingPadStore } from './lib/walking-pad-store.js'
import type { Config } from './env.js'
import { createPaperFromConfig } from './lib/paper.js'
import { composeReading } from './lib/reading-jobs.js'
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

  const garmin = createGarminClient({ apiKey: config.GARMIN_API_KEY, log })
  const garminSync = createGarminSync({
    db: database.db,
    garmin,
    config,
    clock: () => new Date(),
    log,
  })

  const core = {
    config,
    db: database.db,
    clock: () => new Date(),
    log,
    astro: createAstroSources(config),
    usage: createUsageSource(database.db),
    telemetry,
    clickhouse: createClickHouse({
      url: config.CLICKHOUSE_URL,
      user: config.CLICKHOUSE_USER,
      password: config.CLICKHOUSE_PASSWORD,
    }),
    uptime: uptimeKuma,
    garmin,
    garminSync,
    finance: createFinanceService({
      baseUrl: `http://127.0.0.1:${config.FIN_SERVICE_PORT}`,
      token: config.FIN_SERVICE_TOKEN,
      log,
    }),
    mail: createMailCore(config),
    modelpick: createModelPick({ baseUrl: `http://127.0.0.1:${config.MODELPICK_PORT}`, log }),
    paper: createPaperFromConfig(config, log),
    walkingPad: createWalkingPadStore(database.db),
    walkingPadLive: createLiveSnapshotStore(),
    ...createProductivityPorts(config),
    ...createStrengthStores(database.db),
  }
  const deps: AppDeps = { ...core, ...composeReading(core) }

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
