// The SQL of the reading group: the shelf read-model (book, user_book), the telemetry stats (reading_stat) and
// the match map (book_sync_map). Every method is one statement or one loop of them; the decisions around them
// live in reading-store.ts, reading-match.ts and the two cron jobs. No fake: its test runs on a real Postgres.

import { and, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm'
import type { Db } from '../db/index.js'
import { book, bookSyncMap, readingStat, userBook } from '../db/schema.js'
import type {
  HardcoverBookDetail,
  HardcoverSearchHit,
  HardcoverUserBook,
} from '../ports/reading.js'
import type { StatInput } from './reading-link.js'

export type ShelfEntryPatch = {
  status_id: number
  first_started_reading_date?: string
  last_read_date?: string
}

export type NewShelfEntry = ShelfEntryPatch & {
  hardcover_user_book_id: number
  hardcover_book_id: number
  first_started_reading_date: string
}

export function createBookStore(db: Db) {
  return {
    /** Writes a `book` row from full Hardcover metadata. Idempotent on hardcover_book_id. */
    async upsertBook(detail: HardcoverBookDetail, syncedAt: string): Promise<void> {
      await db
        .insert(book)
        .values({
          hardcover_book_id: detail.hardcoverBookId,
          title: detail.title,
          subtitle: detail.subtitle,
          slug: detail.slug,
          headline: detail.headline,
          authors: detail.authors,
          genres: detail.genres,
          pages: detail.pages,
          release_year: detail.releaseYear,
          description: detail.description,
          cover_url: detail.coverUrl,
          community_rating: detail.communityRating,
          ratings_count: detail.ratingsCount,
          synced_at: syncedAt,
        })
        .onConflictDoUpdate({
          target: book.hardcover_book_id,
          set: {
            title: sql`excluded.title`,
            subtitle: sql`excluded.subtitle`,
            slug: sql`excluded.slug`,
            headline: sql`excluded.headline`,
            authors: sql`excluded.authors`,
            genres: sql`excluded.genres`,
            pages: sql`excluded.pages`,
            release_year: sql`excluded.release_year`,
            description: sql`excluded.description`,
            cover_url: sql`excluded.cover_url`,
            community_rating: sql`excluded.community_rating`,
            ratings_count: sql`excluded.ratings_count`,
            synced_at: sql`excluded.synced_at`,
          },
        })
    },

    /** Writes a `book` row from a sparse search hit (no slug, headline, pages or description). */
    async upsertSparseBook(hit: HardcoverSearchHit, syncedAt: string): Promise<void> {
      await db
        .insert(book)
        .values({
          hardcover_book_id: hit.hardcoverBookId,
          title: hit.title,
          subtitle: hit.subtitle,
          authors: hit.authors,
          genres: hit.genres,
          release_year: hit.releaseYear,
          cover_url: hit.coverUrl,
          community_rating: hit.communityRating,
          ratings_count: hit.ratingsCount,
          synced_at: syncedAt,
        })
        .onConflictDoUpdate({
          target: book.hardcover_book_id,
          set: {
            title: sql`excluded.title`,
            subtitle: sql`excluded.subtitle`,
            authors: sql`excluded.authors`,
            genres: sql`excluded.genres`,
            release_year: sql`excluded.release_year`,
            cover_url: sql`excluded.cover_url`,
            community_rating: sql`excluded.community_rating`,
            ratings_count: sql`excluded.ratings_count`,
            synced_at: sql`excluded.synced_at`,
          },
        })
    },

    async upsertUserBooks(rows: HardcoverUserBook[], syncedAt: string): Promise<void> {
      for (const row of rows) {
        await db
          .insert(userBook)
          .values({
            hardcover_user_book_id: row.hardcoverUserBookId,
            hardcover_book_id: row.hardcoverBookId,
            status_id: row.statusId,
            rating: row.rating,
            review_raw: row.reviewRaw,
            has_review: row.hasReview ? 1 : 0,
            first_started_reading_date: row.firstStartedReadingDate,
            first_read_date: row.firstReadDate,
            last_read_date: row.lastReadDate,
            date_added: row.dateAdded,
            edition_id: row.editionId,
            hardcover_updated_at: row.hardcoverUpdatedAt,
            synced_at: syncedAt,
          })
          .onConflictDoUpdate({
            target: userBook.hardcover_user_book_id,
            set: {
              hardcover_book_id: sql`excluded.hardcover_book_id`,
              status_id: sql`excluded.status_id`,
              rating: sql`excluded.rating`,
              review_raw: sql`excluded.review_raw`,
              has_review: sql`excluded.has_review`,
              first_started_reading_date: sql`excluded.first_started_reading_date`,
              first_read_date: sql`excluded.first_read_date`,
              last_read_date: sql`excluded.last_read_date`,
              date_added: sql`excluded.date_added`,
              edition_id: sql`excluded.edition_id`,
              hardcover_updated_at: sql`excluded.hardcover_updated_at`,
              synced_at: sql`excluded.synced_at`,
            },
          })
      }
    },

    /** Every shelf entry joined to its book, most recently updated first. */
    shelfRows() {
      return db
        .select({
          // user_book fields
          hardcoverUserBookId: userBook.hardcover_user_book_id,
          hardcoverBookId: userBook.hardcover_book_id,
          statusId: userBook.status_id,
          rating: userBook.rating,
          hasReview: userBook.has_review,
          startedDate: userBook.first_started_reading_date,
          readDate: userBook.first_read_date,
          lastReadDate: userBook.last_read_date,
          dateAdded: userBook.date_added,
          hardcoverUpdatedAt: userBook.hardcover_updated_at,
          // book fields
          title: book.title,
          subtitle: book.subtitle,
          slug: book.slug,
          authors: book.authors,
          genres: book.genres,
          pages: book.pages,
          releaseYear: book.release_year,
          coverUrl: book.cover_url,
          communityRating: book.community_rating,
          ratingsCount: book.ratings_count,
        })
        .from(userBook)
        .leftJoin(book, sql`${userBook.hardcover_book_id} = ${book.hardcover_book_id}`)
        .orderBy(desc(userBook.hardcover_updated_at))
    },

    /** The telemetry of every confirmed match, keyed by its Hardcover book. */
    confirmedStats() {
      return db
        .select({
          hardcover_book_id: bookSyncMap.hardcover_book_id,
          total_read_seconds: readingStat.total_read_seconds,
          pages_read: readingStat.pages_read,
          current_percent: readingStat.current_percent,
          sessions: readingStat.sessions,
          last_read_at: readingStat.last_read_at,
        })
        .from(bookSyncMap)
        .innerJoin(readingStat, eq(bookSyncMap.book_key, readingStat.book_key))
        .where(and(eq(bookSyncMap.confirmed, 1), isNotNull(bookSyncMap.hardcover_book_id)))
    },

    /** Stat rows whose map entry is not confirmed, most recently read first. */
    unmatched() {
      return db
        .select({
          bookKey: bookSyncMap.book_key,
          readingTitle: readingStat.title,
          readingAuthor: readingStat.author,
          currentPercent: readingStat.current_percent,
          lastReadAt: readingStat.last_read_at,
          candidateBookId: bookSyncMap.hardcover_book_id,
          candidateTitle: book.title,
          candidateAuthors: book.authors,
          candidateCoverUrl: book.cover_url,
        })
        .from(bookSyncMap)
        .innerJoin(readingStat, eq(bookSyncMap.book_key, readingStat.book_key))
        .leftJoin(book, eq(bookSyncMap.hardcover_book_id, book.hardcover_book_id))
        .where(eq(bookSyncMap.confirmed, 0))
        .orderBy(desc(readingStat.last_read_at))
    },

    async mapEntry(bookKey: string) {
      const rows = await db
        .select({
          book_key: bookSyncMap.book_key,
          hardcover_book_id: bookSyncMap.hardcover_book_id,
        })
        .from(bookSyncMap)
        .where(eq(bookSyncMap.book_key, bookKey))
        .limit(1)
      return rows[0]
    },

    async confirmMap(bookKey: string, updatedAt: string): Promise<void> {
      await db
        .update(bookSyncMap)
        .set({
          confirmed: 1, // 0 | 1
          updated_at: updatedAt,
        })
        .where(eq(bookSyncMap.book_key, bookKey))
    },

    /** One row per key (last wins): Postgres rejects an upsert that hits the same row twice. */
    async upsertReadingStats(stats: StatInput[], syncedAt: string): Promise<number> {
      if (stats.length === 0) return 0
      const unique = [...new Map(stats.map((s) => [s.bookKey, s])).values()]

      await db
        .insert(readingStat)
        .values(
          unique.map((s) => ({
            book_key: s.bookKey,
            title: s.title ?? null,
            author: s.author ?? null,
            total_read_seconds: s.totalReadSeconds,
            pages_read: s.pagesRead,
            current_percent: s.currentPercent,
            sessions: s.sessions,
            last_read_at: s.lastReadAt ?? null,
            raw: s.raw ?? null,
            synced_at: syncedAt,
          })),
        )
        .onConflictDoUpdate({
          target: readingStat.book_key,
          set: {
            title: sql`excluded.title`,
            author: sql`excluded.author`,
            total_read_seconds: sql`excluded.total_read_seconds`,
            pages_read: sql`excluded.pages_read`,
            current_percent: sql`excluded.current_percent`,
            sessions: sql`excluded.sessions`,
            last_read_at: sql`excluded.last_read_at`,
            raw: sql`excluded.raw`,
            synced_at: sql`excluded.synced_at`,
          },
        })

      return unique.length
    },

    /** Ids of the books a map entry points at whose row was written sparse (`slug IS NULL`). */
    async sparseMatchedBookIds(): Promise<number[]> {
      const rows = await db
        .selectDistinct({ hardcoverBookId: book.hardcover_book_id })
        .from(book)
        .innerJoin(bookSyncMap, eq(bookSyncMap.hardcover_book_id, book.hardcover_book_id))
        .where(isNull(book.slug))
      return rows.map((r) => r.hardcoverBookId)
    },

    /** Stat rows that have no map entry yet. */
    unmappedStats() {
      return db
        .select({
          book_key: readingStat.book_key,
          title: readingStat.title,
          author: readingStat.author,
        })
        .from(readingStat)
        .leftJoin(bookSyncMap, sql`${readingStat.book_key} = ${bookSyncMap.book_key}`)
        .where(isNull(bookSyncMap.book_key))
    },

    /** Records that a stat row was scanned and found no candidate, so the next scan skips it. */
    async markNoCandidate(bookKey: string): Promise<void> {
      await db
        .insert(bookSyncMap)
        .values({
          book_key: bookKey,
          hardcover_book_id: null,
          confirmed: 0, // 0 | 1
        })
        .onConflictDoNothing()
    },

    async mapCandidate(entry: {
      bookKey: string
      hardcoverBookId: number
      confirmed: number // 0 | 1
    }): Promise<void> {
      await db
        .insert(bookSyncMap)
        .values({
          book_key: entry.bookKey,
          hardcover_book_id: entry.hardcoverBookId,
          hardcover_edition_id: null,
          confirmed: entry.confirmed,
        })
        .onConflictDoNothing()
    },

    /** Confirmed maps joined with their stat and the current shelf entry (null user-book columns: not on the shelf). */
    reconcileCandidates() {
      return db
        .select({
          book_key: bookSyncMap.book_key,
          hardcover_book_id: bookSyncMap.hardcover_book_id,
          hardcover_edition_id: bookSyncMap.hardcover_edition_id,
          // reading telemetry
          total_read_seconds: readingStat.total_read_seconds,
          sessions: readingStat.sessions,
          current_percent: readingStat.current_percent,
          last_read_at: readingStat.last_read_at,
          // existing shelf entry (if any)
          hardcover_user_book_id: userBook.hardcover_user_book_id,
          current_status_id: userBook.status_id,
        })
        .from(bookSyncMap)
        .innerJoin(readingStat, eq(bookSyncMap.book_key, readingStat.book_key))
        .leftJoin(userBook, eq(bookSyncMap.hardcover_book_id, userBook.hardcover_book_id))
        .where(and(eq(bookSyncMap.confirmed, 1), isNotNull(bookSyncMap.hardcover_book_id)))
    },

    /** Write-through of a status change pushed to Hardcover, so `GET /reading` reflects it at once. */
    async updateShelfEntry(userBookId: number, patch: ShelfEntryPatch): Promise<void> {
      await db.update(userBook).set(patch).where(eq(userBook.hardcover_user_book_id, userBookId))
    },

    /** Write-through of a shelf entry created on Hardcover. */
    async insertShelfEntry(entry: NewShelfEntry): Promise<void> {
      await db
        .insert(userBook)
        .values({ ...entry, has_review: 0 }) // 0 | 1
        .onConflictDoNothing()
    },
  }
}

export type BookStore = ReturnType<typeof createBookStore>
