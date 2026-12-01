import { Cron } from 'croner'
import type { Logger } from '../ports/deps.js'
import type {
  ReadingJobs,
  ReadingLink,
  UserBookCreateInput,
  UserBookUpdateInput,
} from '../ports/reading.js'
import { runReadingMatch, type MatchDeps } from '../lib/reading-match.js'
import { cronOptions, fireTick } from './traced-tick.js'

export type ReconcileDeps = MatchDeps & { readingLink: ReadingLink }

/**
 * The start date is only ours to set while the shelf entry has not started reading yet
 * (status below 2). Moving reading -> read must keep the real start date.
 */
export function shouldSetStartDate(currentStatus: number): boolean {
  return currentStatus < 2
}

/**
 * The match scan, then every confirmed book's status pushed up to Hardcover (never downgraded) and written
 * through to the local shelf. Never throws; a failure counts as an error. Callers go through
 * `ReadingJobs.reconcile`, which runs it one at a time.
 */
export async function reconcileHardcover(deps: ReconcileDeps): Promise<{
  matched: number
  reconciled: number
  errors: number
}> {
  const { hardcover, books, readingLink, clock, log } = deps
  log.info('[hardcover-reconcile] starting')

  let errors = 0
  let reconciled = 0
  let matched = 0

  try {
    // Step 0: run the match scan first so the shelf mirror is fresh.
    const matchResult = await runReadingMatch(deps)
    matched = matchResult.matched
    log.info(
      `[hardcover-reconcile] match scan done: scanned=${matchResult.scanned} matched=${matchResult.matched} autoConfirmed=${matchResult.autoConfirmed} enriched=${matchResult.enriched}`,
    )

    // Step 1: find confirmed maps joined with their stat and current shelf entry.
    const rows = await books.reconcileCandidates()

    for (const row of rows) {
      const hardcoverBookId = row.hardcover_book_id
      if (hardcoverBookId === null) continue

      // Compute desired status.
      let desiredStatus: number
      if ((row.current_percent ?? 0) >= 95) {
        desiredStatus = 3 // Read
      } else if ((row.total_read_seconds ?? 0) > 0 || (row.sessions ?? 0) > 0) {
        desiredStatus = 2 // Currently Reading
      } else {
        continue // no activity yet
      }

      const currentStatus = row.current_status_id ?? 0

      // Never downgrade: if Hardcover already reflects the same or a higher status, skip.
      if (desiredStatus <= currentStatus) continue

      const date = ((row.last_read_at as string | null) ?? clock().toISOString()).slice(0, 10)
      const setStartDate = shouldSetStartDate(currentStatus)

      try {
        if (row.hardcover_user_book_id !== null) {
          // Update existing user_book on Hardcover.
          const object: UserBookUpdateInput = {
            status_id: desiredStatus,
          }
          if (setStartDate) object.first_started_reading_date = date
          if (desiredStatus === 3) object.last_read_date = date

          await hardcover.updateUserBook(row.hardcover_user_book_id, object)

          // Write-through to local DB so GET /reading reflects it immediately.
          await books.updateShelfEntry(row.hardcover_user_book_id, {
            status_id: desiredStatus,
            ...(setStartDate ? { first_started_reading_date: date } : {}),
            ...(desiredStatus === 3 ? { last_read_date: date } : {}),
          })
        } else {
          // Not on shelf yet — insert.
          const create: UserBookCreateInput = {
            book_id: hardcoverBookId,
            status_id: desiredStatus,
            first_started_reading_date: date,
          }
          if (row.hardcover_edition_id !== null) create.edition_id = row.hardcover_edition_id
          if (desiredStatus === 3) create.last_read_date = date

          const newId = await hardcover.insertUserBook(create)

          // Write-through: insert into local user_book table.
          await books.insertShelfEntry({
            hardcover_user_book_id: newId,
            hardcover_book_id: hardcoverBookId,
            status_id: desiredStatus,
            first_started_reading_date: date,
            ...(desiredStatus === 3 ? { last_read_date: date } : {}),
          })
        }

        reconciled++
      } catch (err) {
        errors++
        log.error(`[hardcover-reconcile] error for book_key=${row.book_key}`, err)
      }
    }

    log.info(
      `[hardcover-reconcile] done: matched=${matched} reconciled=${reconciled} errors=${errors}`,
    )
  } catch (e) {
    errors++
    log.error('[hardcover-reconcile] fatal error', e)
  } finally {
    // Second shelf push after the 05:00 sync: its own push dies with a hung or restarted run.
    readingLink.pushShelf()
  }

  return { matched, reconciled, errors }
}

export function registerHardcoverReconcileCron({
  config,
  log,
  readingJobs,
}: {
  config: { HARDCOVER_API_KEY: string }
  log: Logger
  readingJobs: Pick<ReadingJobs, 'reconcile'>
}): Cron[] {
  if (!config.HARDCOVER_API_KEY) {
    log.warn('[hardcover-reconcile] HARDCOVER_API_KEY not set — cron disabled')
    return []
  }

  // Daily at 05:30 Europe/Berlin — after the 05:00 shelf sync so the mirror is fresh.
  const job = new Cron('30 5 * * *', cronOptions('hardcover-reconcile'), () => {
    fireTick('cron.hardcover-reconcile.scheduled', { 'cron.schedule': '30 5 * * *' }, () =>
      readingJobs.reconcile(),
    )
  })

  log.info('[hardcover-reconcile] cron registered (daily at 05:30 Europe/Berlin)')
  return [job]
}
