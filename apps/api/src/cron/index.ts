import type { Cron } from 'croner'
import type { AppDeps } from '../ports/deps.js'
import { registerGarminSyncCron } from './garmin-sync.js'
import { registerHardcoverSyncCron } from './hardcover-sync.js'
import { registerHardcoverReconcileCron } from './hardcover-reconcile.js'

/** Schedules the jobs and returns their stop: no tick starts after it; one already running is not waited for. */
export function startCronJobs({
  config,
  log,
  readingJobs,
}: Pick<AppDeps, 'config' | 'log' | 'readingJobs'>): () => void {
  if (!config.CRONS_ENABLED) {
    log.info('crons disabled (CRONS_ENABLED=false)')
    return () => {}
  }
  const jobs: Cron[] = [
    ...registerGarminSyncCron(),
    ...registerHardcoverSyncCron({ config, log, readingJobs }),
    ...registerHardcoverReconcileCron({ config, log, readingJobs }),
  ]
  return () => {
    for (const job of jobs.splice(0)) job.stop()
  }
}
