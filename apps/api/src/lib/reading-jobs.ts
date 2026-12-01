import { createBookStore } from './book-store.js'
import { createHardcover } from '../clients/hardcover.js'
import { reconcileHardcover, type ReconcileDeps } from '../cron/hardcover-reconcile.js'
import { syncHardcoverShelf } from '../cron/hardcover-sync.js'
import type { CoreDeps } from '../ports/deps.js'
import type { ReadingJobs, ReadingPorts } from '../ports/reading.js'
import { createLlmMatchJudge } from './reading-match.js'
import { createReadingLink } from './reading-store.js'

/** One run at a time per job; a call during a run is skipped with the job's empty result. */
function oneAtATime<T>(
  name: string,
  { log }: Pick<CoreDeps, 'log'>,
  skipped: T,
  run: () => Promise<T>,
): () => Promise<T> {
  let inProgress = false
  return async () => {
    if (inProgress) {
      log.info(`[${name}] already in progress — skipping`)
      return skipped
    }
    inProgress = true
    try {
      return await run()
    } finally {
      inProgress = false
    }
  }
}

/**
 * The two Hardcover jobs over the group's ports. The daily cron and `POST /reading/sync` call the same `sync`,
 * so a run from either is skipped while the other is in progress.
 */
export function createReadingJobs(deps: ReconcileDeps): ReadingJobs {
  return {
    sync: oneAtATime('hardcover-sync', deps, { upserted: 0, errors: 0 }, () =>
      syncHardcoverShelf(deps),
    ),
    reconcile: oneAtATime(
      'hardcover-reconcile',
      deps,
      { matched: 0, reconciled: 0, errors: 0 },
      () => reconcileHardcover(deps),
    ),
  }
}

/** The real adapters of the reading group, built once by the composition root. */
export function composeReading({ config, db, clock, log }: CoreDeps): ReadingPorts {
  const books = createBookStore(db)
  const hardcover = createHardcover({ apiKey: config.HARDCOVER_API_KEY })
  const readingLink = createReadingLink({
    statsCmd: config.READING_STATS_SOURCE_CMD,
    sinkCmd: config.READING_SHELF_SINK_CMD,
    books,
    clock,
    log,
  })
  const matchJudge = createLlmMatchJudge(config)
  const readingJobs = createReadingJobs({ hardcover, books, readingLink, matchJudge, clock, log })
  return { hardcover, books, readingLink, matchJudge, readingJobs }
}
