import type { Cron } from 'croner'
import { env } from '../env.js'
import { log } from '../telemetry.js'
import { registerGarminSyncCron } from './garmin-sync.js'
import { registerHardcoverSyncCron } from './hardcover-sync.js'
import { registerHardcoverReconcileCron } from './hardcover-reconcile.js'

const jobs: Cron[] = []

export function registerCronJobs() {
  if (!env.CRONS_ENABLED) {
    log.info('crons disabled (CRONS_ENABLED=false)')
    return
  }
  jobs.push(
    ...registerGarminSyncCron(),
    ...registerHardcoverSyncCron(),
    ...registerHardcoverReconcileCron(),
  )
}

/** No tick starts after this; one already running is not waited for. */
export function stopCronJobs() {
  for (const job of jobs.splice(0)) job.stop()
}
