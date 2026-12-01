import { Elysia } from 'elysia'
import { z } from 'zod'
import type { AppDeps } from '../ports/deps.js'
import { buildReadingShelf, confirmMatch, listUnmatched } from '../lib/reading-store.js'

// ── Shared Zod schemas ────────────────────────────────────────────────────────

const ShelfItemSchema = z.object({
  hardcoverBookId: z.number().int(),
  title: z.string(),
  subtitle: z.string().nullable(),
  slug: z
    .string()
    .nullable()
    .describe('Hardcover slug — build a link as hardcover.app/books/{slug}'),
  authors: z.array(z.string()),
  genres: z.array(z.string()),
  pages: z.number().int().nullable(),
  releaseYear: z.number().int().nullable(),
  coverUrl: z.string().nullable(),
  communityRating: z.number().nullable().describe('Hardcover community rating'),
  ratingsCount: z.number().int().nullable(),
  statusId: z.number().int(),
  status: z.string().describe('Human-readable status label'),
  rating: z.number().nullable(),
  hasReview: z.boolean(),
  startedDate: z.string().nullable().describe('first_started_reading_date from Hardcover'),
  readDate: z.string().nullable().describe('first_read_date from Hardcover'),
  lastReadDate: z.string().nullable(),
  dateAdded: z.string().nullable(),
  stats: z
    .object({
      totalReadSeconds: z.number().int(),
      pagesRead: z.number().int(),
      currentPercent: z.number(),
      sessions: z.number().int(),
      lastReadAt: z.string().nullable(),
    })
    .nullable()
    .describe(
      'Reading-stat telemetry joined via book_sync_map (confirmed matches only); null when unmatched',
    ),
})

const SummarySchema = z.object({
  total: z.number().int(),
  wantToRead: z.number().int(),
  currentlyReading: z.number().int(),
  read: z.number().int(),
  paused: z.number().int(),
  dnf: z.number().int(),
  ratedCount: z.number().int(),
  avgRating: z.number().nullable().describe('Mean of non-null ratings, rounded to 2 dp'),
})

// ── Route handlers ────────────────────────────────────────────────────────────

export function readingRoutes({
  books,
  readingLink,
  readingJobs,
  clock,
}: Pick<AppDeps, 'books' | 'readingLink' | 'readingJobs' | 'clock'>) {
  return new Elysia({ prefix: '/reading' })
    .get(
      '',
      async () => {
        await readingLink.pullForPageOpen()
        return buildReadingShelf(books)
      },
      {
        response: {
          200: z.object({
            summary: SummarySchema,
            shelf: z.array(ShelfItemSchema),
          }),
        },
        detail: {
          tags: ['Reading'],
          summary: 'Hardcover shelf with summary',
          description:
            'Returns the full Hardcover.app shelf joined to book metadata, ordered by most-recently-updated. Includes a summary block with counts by status and average rating. The `stats` field on each shelf item is populated from reading-stat telemetry via confirmed book_sync_map matches; null when no confirmed match exists.',
          security: [{ BearerAuth: [] }],
        },
      },
    )
    .get('/unmatched', () => listUnmatched(books), {
      response: {
        200: z.object({
          unmatched: z.array(
            z.object({
              bookKey: z.string(),
              readingTitle: z.string().nullable(),
              readingAuthor: z.string().nullable(),
              currentPercent: z.number(),
              candidateBookId: z.number().int().nullable(),
              candidateTitle: z.string().nullable(),
              candidateAuthors: z.array(z.string()),
              candidateCoverUrl: z.string().nullable(),
            }),
          ),
        }),
      },
      detail: {
        tags: ['Reading'],
        summary: 'List unconfirmed book matches',
        description:
          'Returns reading-stat rows whose book_sync_map entry has confirmed=0 — books the matcher found a Hardcover candidate for but could not auto-confirm, plus books with no candidate at all. Includes the telemetry title/author and the candidate book metadata. Use `POST /reading/match` to confirm a specific entry. Ordered by most-recently-read first.',
        security: [{ BearerAuth: [] }],
      },
    })
    .post('/sync', () => readingJobs.sync(), {
      response: {
        200: z.object({
          upserted: z.number().int().describe('Shelf rows pulled from Hardcover and upserted'),
          errors: z.number().int().describe('Errors encountered during the sync run'),
        }),
      },
      detail: {
        tags: ['Reading'],
        summary: 'Trigger a Hardcover shelf sync',
        description:
          'Runs the Hardcover shelf pull on demand — the same job the daily cron runs — and upserts books and shelf rows into the read-model. Idempotent and guarded against concurrent runs (a run already in progress is skipped). Returns the number of shelf rows processed and any errors. Use this to reflect Hardcover changes immediately instead of waiting for the scheduled sync.',
        security: [{ BearerAuth: [] }],
      },
    })
    .post(
      '/match',
      async ({ body, set }) => {
        if ((await confirmMatch({ books, clock }, body.bookKey)) === 'no-candidate') {
          set.status = 404
          return {
            confirmed: false,
            bookKey: body.bookKey,
            error: 'No candidate found for this bookKey',
          }
        }

        return { confirmed: true, bookKey: body.bookKey }
      },
      {
        body: z.object({ bookKey: z.string() }),
        response: {
          200: z.object({ confirmed: z.boolean(), bookKey: z.string() }),
          404: z.object({ confirmed: z.boolean(), bookKey: z.string(), error: z.string() }),
        },
        detail: {
          tags: ['Reading'],
          summary: 'Confirm a book match',
          description:
            'Sets confirmed=1 on the book_sync_map row for the given bookKey, promoting the candidate Hardcover book to a confirmed match. The next reconcile run will then write status/date back to Hardcover. Returns 404 if the bookKey has no map entry or no candidate was found by the matcher.',
          security: [{ BearerAuth: [] }],
        },
      },
    )
}
