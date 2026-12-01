import type { BookStore } from '../lib/book-store.js'

export type { BookStore }

// ── Hardcover ─────────────────────────────────────────────────────────────────

export type HardcoverSearchHit = {
  hardcoverBookId: number
  title: string
  subtitle: string | null
  authors: string[]
  releaseYear: number | null
  coverUrl: string | null
  genres: string[]
  communityRating: number | null
  ratingsCount: number | null
}

// Full book metadata — the complete field set the shelf sync pulls, fetchable
// for a single book by id (search hits are sparse: no slug/headline/pages/description).
export type HardcoverBookDetail = {
  hardcoverBookId: number
  title: string
  subtitle: string | null
  slug: string | null
  headline: string | null
  pages: number | null
  releaseYear: number | null
  description: string | null
  coverUrl: string | null
  authors: string[]
  genres: string[]
  communityRating: number | null
  ratingsCount: number | null
}

export type HardcoverUserBook = {
  // shelf fields
  hardcoverUserBookId: number
  hardcoverBookId: number
  statusId: number
  rating: number | null
  reviewRaw: string | null
  hasReview: boolean
  firstStartedReadingDate: string | null
  firstReadDate: string | null
  lastReadDate: string | null
  dateAdded: string | null
  hardcoverUpdatedAt: string | null
  editionId: number | null
  // normalized book fields
  title: string
  subtitle: string | null
  slug: string | null
  headline: string | null
  pages: number | null
  releaseYear: number | null
  description: string | null
  coverUrl: string | null
  authors: string[]
  genres: string[]
  communityRating: number | null
  ratingsCount: number | null
}

export interface UserBookUpdateInput {
  status_id?: number
  first_started_reading_date?: string
  last_read_date?: string
  edition_id?: number
}

export interface UserBookCreateInput extends UserBookUpdateInput {
  book_id: number
}

/** The Hardcover.app GraphQL API, one method per thing Argo asks of it. Every method throws on an upstream error. */
export type Hardcover = {
  /** Up to 5 hits ordered by Hardcover relevance; [] for an empty query. */
  searchBook(query: { title: string; author?: string | null }): Promise<HardcoverSearchHit[]>
  /** One book's full metadata; null when the id is unknown. */
  fetchBook(id: number): Promise<HardcoverBookDetail | null>
  updateUserBook(userBookId: number, object: UserBookUpdateInput): Promise<void>
  /** Returns the new user_book id. */
  insertUserBook(object: UserBookCreateInput): Promise<number>
  /** The authenticated user's whole shelf. */
  myShelf(): Promise<HardcoverUserBook[]>
}

// ── The homelab link and the match judge ──────────────────────────────────────

/** The reading stats pulled from, and the shelf pushed to, the homelab commands. None of them throws. */
export type ReadingLink = {
  /** Single-flight pull of the stats into the store; true when rows were stored. */
  pullStats(): Promise<boolean>
  /** Page-open hook: a throttled pull, then a background push if it ran. */
  pullForPageOpen(): Promise<void>
  /** Fire-and-forget push of the current shelf; requests during a push coalesce into one trailing push. */
  pushShelf(): void
}

export type MatchVerdict = { index: number; confidence: 'high' | 'medium' | 'low' }

/** Picks the candidate that is the same book as a messy reading record; null when it cannot or will not. Never throws. */
export type MatchJudge = (
  reading: { title: string; author: string | null },
  candidates: HardcoverSearchHit[],
) => Promise<MatchVerdict | null>

// ── The group's deps ──────────────────────────────────────────────────────────

export type ReadingJobs = {
  /** The shelf pull: the daily cron and `POST /reading/sync` both run it, one at a time. */
  sync(): Promise<{ upserted: number; errors: number }>
  /** The match scan, then the status write-back to Hardcover; the daily cron runs it, one at a time. */
  reconcile(): Promise<{ matched: number; reconciled: number; errors: number }>
}

export type ReadingPorts = {
  hardcover: Hardcover
  books: BookStore
  readingLink: ReadingLink
  matchJudge: MatchJudge
  readingJobs: ReadingJobs
}
