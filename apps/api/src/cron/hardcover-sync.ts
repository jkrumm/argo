import { Cron } from 'croner'
import type { Clock, Logger } from '../ports/deps.js'
import type { BookStore, Hardcover, ReadingJobs, ReadingLink } from '../ports/reading.js'
import { cronOptions, fireTick } from './traced-tick.js'

/**
 * The shelf pull: stat rows from the homelab, the shelf from Hardcover, then books and shelf entries into the
 * read-model. Never throws; a failure counts as an error. Callers go through `ReadingJobs.sync`, which runs it
 * one at a time.
 */
export async function syncHardcoverShelf({
  hardcover,
  books,
  readingLink,
  clock,
  log,
}: {
  hardcover: Hardcover
  books: BookStore
  readingLink: ReadingLink
  clock: Clock
  log: Logger
}): Promise<{ upserted: number; errors: number }> {
  log.info('[hardcover-sync] starting')
  let errors = 0
  let upserted = 0

  try {
    // Stat rows first so the 05:30 reconcile sees them; never throws.
    await readingLink.pullStats()

    const rows = await hardcover.myShelf()
    upserted = rows.length

    const now = clock().toISOString()
    for (const row of rows) {
      await books.upsertBook(row, now)
    }
    await books.upsertUserBooks(rows, now)

    log.info(`[hardcover-sync] done: upserted=${upserted}`)
  } catch (e) {
    errors += 1
    log.error('[hardcover-sync] failed', e)
  } finally {
    readingLink.pushShelf() // fire-and-forget: the coalescer swallows push errors
  }

  return { upserted, errors }
}

export function registerHardcoverSyncCron({
  config,
  log,
  readingJobs,
}: {
  config: { HARDCOVER_API_KEY: string }
  log: Logger
  readingJobs: Pick<ReadingJobs, 'sync'>
}): Cron[] {
  if (!config.HARDCOVER_API_KEY) {
    log.warn('[hardcover-sync] HARDCOVER_API_KEY not set — cron disabled')
    return []
  }

  // Daily at 05:00 Europe/Berlin — low-traffic hour, well clear of midnight crons.
  const job = new Cron('0 5 * * *', cronOptions('hardcover-sync'), () => {
    fireTick('cron.hardcover-sync.scheduled', { 'cron.schedule': '0 5 * * *' }, () =>
      readingJobs.sync(),
    )
  })

  log.info('[hardcover-sync] cron registered (daily at 05:00 Europe/Berlin)')
  return [job]
}
