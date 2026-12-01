import { createDb } from '../db/index.js'
import { book, bookSyncMap, readingStat, userBook } from '../db/schema.js'
import type {
  HardcoverBookDetail,
  HardcoverSearchHit,
  HardcoverUserBook,
} from '../ports/reading.js'

/** A pool on the server tier's database (`DATABASE_URL` of scripts/test.sh), separate from the app's singleton. */
export function openTestDatabase() {
  const url = Bun.env['DATABASE_URL']
  if (!url) throw new Error('DATABASE_URL is not set: run this test through scripts/test.sh')
  return createDb(url)
}

export type TestDb = ReturnType<typeof openTestDatabase>['db']

/** Empties the reading tables, children first. */
export async function clearReading(db: TestDb): Promise<void> {
  await db.delete(userBook)
  await db.delete(bookSyncMap)
  await db.delete(readingStat)
  await db.delete(book)
}

export const bookDetail = (over: Partial<HardcoverBookDetail> = {}): HardcoverBookDetail => ({
  hardcoverBookId: 1,
  title: 'Dune',
  subtitle: null,
  slug: 'dune',
  headline: 'Spice',
  pages: 412,
  releaseYear: 1965,
  description: 'A desert planet.',
  coverUrl: 'https://img.example/dune.jpg',
  authors: ['Frank Herbert'],
  genres: ['Science fiction'],
  communityRating: 4.3,
  ratingsCount: 1000,
  ...over,
})

export const shelfBook = (over: Partial<HardcoverUserBook> = {}): HardcoverUserBook => ({
  ...bookDetail(),
  hardcoverUserBookId: 100,
  statusId: 3,
  rating: 4.5,
  reviewRaw: null,
  hasReview: false,
  firstStartedReadingDate: '2026-01-02',
  firstReadDate: '2026-01-20',
  lastReadDate: '2026-01-20',
  dateAdded: '2026-01-01',
  hardcoverUpdatedAt: '2026-01-20T10:00:00.000Z',
  editionId: null,
  ...over,
})

export const searchHit = (over: Partial<HardcoverSearchHit> = {}): HardcoverSearchHit => ({
  hardcoverBookId: 1,
  title: 'Dune',
  subtitle: null,
  authors: ['Frank Herbert'],
  releaseYear: 1965,
  coverUrl: 'https://img.example/dune.jpg',
  genres: ['Science fiction'],
  communityRating: 4.3,
  ratingsCount: 1000,
  ...over,
})
