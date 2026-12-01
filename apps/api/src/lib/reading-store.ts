import { runCommand, splitCommand } from '../clients/command.js'
import type { BookStore, ReadingLink } from '../ports/reading.js'
import type { Clock, Logger } from '../ports/deps.js'
import {
  createCoalescer,
  createSingleFlight,
  createThrottle,
  parsePulledStats,
} from './reading-link.js'

// ── Status id → label map ─────────────────────────────────────────────────────

const STATUS_LABELS: Record<number, string> = {
  1: 'Want to Read',
  2: 'Currently Reading',
  3: 'Read',
  4: 'Paused',
  5: 'Did Not Finish',
  6: 'Ignored',
}

// ── Shelf ─────────────────────────────────────────────────────────────────────

/** The exact body `GET /reading` returns; also what the shelf sink command receives on stdin. */
export async function buildReadingShelf(books: BookStore) {
  const rows = await books.shelfRows()

  // Confirmed stats joined via book_sync_map.
  const statsRows = await books.confirmedStats()

  const statsMap = new Map<
    number,
    {
      totalReadSeconds: number
      pagesRead: number
      currentPercent: number
      sessions: number
      lastReadAt: string | null
    }
  >()
  for (const s of statsRows) {
    if (s.hardcover_book_id !== null) {
      statsMap.set(s.hardcover_book_id, {
        totalReadSeconds: s.total_read_seconds,
        pagesRead: s.pages_read,
        currentPercent: s.current_percent,
        sessions: s.sessions,
        lastReadAt: (s.last_read_at as string | null) ?? null,
      })
    }
  }

  // Build shelf items
  const shelf = rows.map((r) => ({
    hardcoverBookId: r.hardcoverBookId,
    title: r.title ?? '',
    subtitle: r.subtitle ?? null,
    slug: r.slug ?? null,
    authors: (r.authors as string[] | null) ?? [],
    genres: (r.genres as string[] | null) ?? [],
    pages: r.pages ?? null,
    releaseYear: r.releaseYear ?? null,
    coverUrl: r.coverUrl ?? null,
    communityRating: r.communityRating ?? null,
    ratingsCount: r.ratingsCount ?? null,
    statusId: r.statusId,
    status: STATUS_LABELS[r.statusId] ?? 'Unknown',
    rating: r.rating ?? null,
    hasReview: r.hasReview === 1,
    startedDate: r.startedDate ?? null,
    readDate: r.readDate ?? null,
    lastReadDate: r.lastReadDate ?? null,
    dateAdded: r.dateAdded ?? null,
    stats: statsMap.get(r.hardcoverBookId) ?? null,
  }))

  // Compute summary
  const total = shelf.length
  const wantToRead = shelf.filter((s) => s.statusId === 1).length
  const currentlyReading = shelf.filter((s) => s.statusId === 2).length
  const read = shelf.filter((s) => s.statusId === 3).length
  const paused = shelf.filter((s) => s.statusId === 4).length
  const dnf = shelf.filter((s) => s.statusId === 5).length

  const ratedRows = shelf.filter((s) => s.rating !== null)
  const ratedCount = ratedRows.length
  const avgRating =
    ratedCount > 0
      ? Math.round((ratedRows.reduce((sum, s) => sum + (s.rating ?? 0), 0) / ratedCount) * 100) /
        100
      : null

  return {
    summary: {
      total,
      wantToRead,
      currentlyReading,
      read,
      paused,
      dnf,
      ratedCount,
      avgRating,
    },
    shelf,
  }
}

// ── Match review ──────────────────────────────────────────────────────────────

/** The body of `GET /reading/unmatched`. */
export async function listUnmatched(books: BookStore) {
  const rows = await books.unmatched()

  return {
    unmatched: rows.map((r) => ({
      bookKey: r.bookKey,
      readingTitle: r.readingTitle ?? null,
      readingAuthor: r.readingAuthor ?? null,
      currentPercent: r.currentPercent,
      candidateBookId: r.candidateBookId ?? null,
      candidateTitle: r.candidateTitle ?? null,
      candidateAuthors: (r.candidateAuthors as string[] | null) ?? [],
      candidateCoverUrl: r.candidateCoverUrl ?? null,
    })),
  }
}

/** Promotes the matcher's candidate for `bookKey` to a confirmed match; 'no-candidate' when there is none. */
export async function confirmMatch(
  { books, clock }: { books: BookStore; clock: Clock },
  bookKey: string,
): Promise<'confirmed' | 'no-candidate'> {
  const entry = await books.mapEntry(bookKey)
  if (!entry || entry.hardcover_book_id === null) return 'no-candidate'

  await books.confirmMap(bookKey, clock().toISOString())
  return 'confirmed'
}

// ── Homelab link: pull stats, push shelf ──────────────────────────────────────

const PULL_TIMEOUT_MS = 8_000
const PUSH_TIMEOUT_MS = 20_000
const PULL_MIN_INTERVAL_MS = 5 * 60_000

type RunCommand = typeof runCommand

/**
 * The homelab link over its two commands (an empty command disables that direction). Each instance owns its
 * single-flight, throttle and push coalescer, so the pull and the push never overlap within one process.
 */
export function createReadingLink({
  statsCmd,
  sinkCmd,
  books,
  clock,
  log,
  run = runCommand,
}: {
  statsCmd: string
  sinkCmd: string
  books: BookStore
  clock: Clock
  log: Logger
  run?: RunCommand
}): ReadingLink {
  /** Runs the stats command and upserts its output. Never throws; true when rows were stored. */
  async function pullOnce(): Promise<boolean> {
    const argv = splitCommand(statsCmd)
    if (argv.length === 0) return false

    try {
      const stdout = await run(argv, { timeoutMs: PULL_TIMEOUT_MS })
      await books.upsertReadingStats(parsePulledStats(stdout), clock().toISOString())
      return true
    } catch (e) {
      log.warn(`[reading] stats pull failed: ${e instanceof Error ? e.message : String(e)}`)
      return false
    }
  }

  async function pushOnce(): Promise<void> {
    const argv = splitCommand(sinkCmd)
    if (argv.length === 0) return

    try {
      const shelf = await buildReadingShelf(books)
      await run(argv, { stdin: JSON.stringify(shelf), timeoutMs: PUSH_TIMEOUT_MS })
    } catch (e) {
      log.warn(`[reading] shelf push failed: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  const pushShelf = createCoalescer(pushOnce)
  // Single-flight pull shared by the page-open path and the sync job, so they never overlap.
  const pullStats = createSingleFlight(pullOnce)
  const throttledPull = createThrottle(pullStats, PULL_MIN_INTERVAL_MS)

  return {
    pullStats,
    pushShelf,
    async pullForPageOpen() {
      if (await throttledPull()) pushShelf()
    },
  }
}
