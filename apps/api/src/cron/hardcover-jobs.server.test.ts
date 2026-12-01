import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { runMigrations } from '../db/index.js'
import { book, bookSyncMap, readingStat, userBook } from '../db/schema.js'
import { fakeDeps, fakeHardcover, fakeReadingLink } from '../ports/fakes.js'
import type { MatchJudge } from '../ports/reading.js'
import {
  bookDetail,
  clearReading,
  openTestDatabase,
  searchHit,
  shelfBook,
} from '../test/reading-seed.js'

// The reconcile job and the match scan on a real database, against a fake Hardcover.

const database = openTestDatabase()
const { db } = database

beforeAll(async () => {
  await runMigrations()
})
beforeEach(() => clearReading(db))
afterAll(() => database.client.end({ timeout: 3 }))

const deps = (overrides: Parameters<typeof fakeDeps>[0] = {}) => fakeDeps({ db, ...overrides })

const stat = (bookKey: string, over: Partial<typeof readingStat.$inferInsert> = {}) =>
  db.insert(readingStat).values({
    book_key: bookKey,
    title: 'Dune',
    author: 'Frank Herbert',
    total_read_seconds: 600,
    sessions: 1,
    current_percent: 20,
    last_read_at: '2026-02-03T12:00:00.000Z',
    ...over,
  })

const confirmed = (bookKey: string, hardcoverBookId: number, edition: number | null = null) =>
  db.insert(bookSyncMap).values({
    book_key: bookKey,
    hardcover_book_id: hardcoverBookId,
    hardcover_edition_id: edition,
    confirmed: 1,
  })

const onShelf = (userBookId: number, bookId: number, over = {}) =>
  db
    .insert(book)
    .values({ hardcover_book_id: bookId, title: 'Dune', slug: 'dune' })
    .onConflictDoNothing()
    .then(() =>
      db.insert(userBook).values({
        hardcover_user_book_id: userBookId,
        hardcover_book_id: bookId,
        status_id: 1,
        ...over,
      }),
    )

describe('the reconcile job', () => {
  test('moves a book on the shelf to reading, writes it up to Hardcover and through to the shelf', async () => {
    await onShelf(500, 1, { status_id: 1 })
    await stat('k')
    await confirmed('k', 1)
    const hardcover = fakeHardcover()
    const readingLink = fakeReadingLink()

    const result = await deps({ hardcover, readingLink }).readingJobs.reconcile()

    expect(result).toEqual({ matched: 0, reconciled: 1, errors: 0 })
    expect(hardcover.calls.updateUserBook).toEqual([
      [500, { status_id: 2, first_started_reading_date: '2026-02-03' }],
    ])
    const [row] = await db.select().from(userBook).where(eq(userBook.hardcover_user_book_id, 500))
    expect(row).toMatchObject({ status_id: 2, first_started_reading_date: '2026-02-03' })
    expect(row?.last_read_date).toBeNull()
    expect(readingLink.pushes).toBe(1)
  })

  test('a finished book keeps its real start date and gets the read date', async () => {
    await onShelf(500, 1, { status_id: 2, first_started_reading_date: '2026-01-05' })
    await stat('k', { current_percent: 97 })
    await confirmed('k', 1)
    const hardcover = fakeHardcover()

    await deps({ hardcover }).readingJobs.reconcile()

    expect(hardcover.calls.updateUserBook).toEqual([
      [500, { status_id: 3, last_read_date: '2026-02-03' }],
    ])
    const [row] = await db.select().from(userBook).where(eq(userBook.hardcover_user_book_id, 500))
    expect(row).toMatchObject({
      status_id: 3,
      first_started_reading_date: '2026-01-05',
      last_read_date: '2026-02-03',
    })
  })

  test('never downgrades, and skips a book with no reading activity', async () => {
    await onShelf(500, 1, { status_id: 3 })
    await stat('done', { current_percent: 30 })
    await confirmed('done', 1)
    await onShelf(501, 2, { status_id: 1 })
    await stat('idle', { total_read_seconds: 0, sessions: 0, current_percent: 0 })
    await confirmed('idle', 2)
    const hardcover = fakeHardcover()

    const result = await deps({ hardcover }).readingJobs.reconcile()

    expect(result).toEqual({ matched: 0, reconciled: 0, errors: 0 })
    expect(hardcover.calls.updateUserBook).toEqual([])
    expect(hardcover.calls.insertUserBook).toEqual([])
  })

  test('a confirmed book that is not on the shelf is inserted on Hardcover and into the shelf', async () => {
    await db.insert(book).values({ hardcover_book_id: 7, title: 'Dune', slug: 'dune' })
    await stat('k', { current_percent: 99 })
    await confirmed('k', 7, 44)
    const hardcover = fakeHardcover()

    const result = await deps({ hardcover }).readingJobs.reconcile()

    expect(result).toEqual({ matched: 0, reconciled: 1, errors: 0 })
    expect(hardcover.calls.insertUserBook).toEqual([
      {
        book_id: 7,
        status_id: 3,
        first_started_reading_date: '2026-02-03',
        edition_id: 44,
        last_read_date: '2026-02-03',
      },
    ])
    const [row] = await db.select().from(userBook)
    expect(row).toMatchObject({
      hardcover_user_book_id: 9000,
      hardcover_book_id: 7,
      status_id: 3,
      has_review: 0,
      first_started_reading_date: '2026-02-03',
      last_read_date: '2026-02-03',
    })
  })

  test('a refused write counts one error, leaves the shelf alone and does not stop the next book', async () => {
    await onShelf(500, 1)
    await onShelf(501, 2)
    await stat('bad')
    await stat('good')
    await confirmed('bad', 1)
    await confirmed('good', 2)
    const hardcover = fakeHardcover({
      updateUserBook: async (id) => {
        if (id === 500) throw new Error('refused')
      },
    })

    const result = await deps({ hardcover }).readingJobs.reconcile()

    expect(result).toEqual({ matched: 0, reconciled: 1, errors: 1 })
    const rows = await db.select().from(userBook).orderBy(userBook.hardcover_user_book_id)
    expect(rows.map((r) => [r.hardcover_user_book_id, r.status_id])).toEqual([
      [500, 1],
      [501, 2],
    ])
  })

  test('runs the match scan first, so a book matched today is reconciled today', async () => {
    await stat('k', { title: 'Dune', author: 'Frank Herbert', current_percent: 99 })
    const hardcover = fakeHardcover({
      searchBook: async () => [searchHit({ hardcoverBookId: 7 })],
      fetchBook: async (id) => bookDetail({ hardcoverBookId: id }),
    })

    const result = await deps({ hardcover }).readingJobs.reconcile()

    expect(result).toEqual({ matched: 1, reconciled: 1, errors: 0 })
    expect(hardcover.calls.insertUserBook).toHaveLength(1)
  })
})

describe('the match scan', () => {
  const scan = async (hardcover = fakeHardcover(), matchJudge?: MatchJudge) => {
    await deps({ hardcover, ...(matchJudge ? { matchJudge } : {}) }).readingJobs.reconcile()
    return db.select().from(bookSyncMap).orderBy(bookSyncMap.book_key)
  }

  test('auto-confirms an exact title with an overlapping author and stores the full book', async () => {
    await stat('k')
    const hardcover = fakeHardcover({
      searchBook: async () => [searchHit({ hardcoverBookId: 7 })],
      fetchBook: async (id) => bookDetail({ hardcoverBookId: id, slug: 'dune' }),
    })

    const maps = await scan(hardcover)

    expect(maps).toHaveLength(1)
    expect(maps[0]).toMatchObject({ book_key: 'k', hardcover_book_id: 7, confirmed: 1 })
    const [stored] = await db.select().from(book)
    expect(stored).toMatchObject({ hardcover_book_id: 7, slug: 'dune', pages: 412 })
  })

  test('marks a stat row with no title, or no search hit, as scanned without a candidate', async () => {
    await stat('untitled', { title: null })
    await stat('unknown', { title: 'Nothing Like It' })

    const maps = await scan()

    expect(maps.map((m) => [m.book_key, m.hardcover_book_id, m.confirmed])).toEqual([
      ['unknown', null, 0],
      ['untitled', null, 0],
    ])
  })

  test('leaves an ambiguous match unconfirmed, unless the judge is sure', async () => {
    await stat('k', { title: 'dune_final.epub', author: null })
    const hardcover = fakeHardcover({
      searchBook: async () => [
        searchHit({ hardcoverBookId: 1, title: 'Dune Messiah' }),
        searchHit({ hardcoverBookId: 2, title: 'Dune' }),
      ],
    })

    const [unsure] = await scan(hardcover)
    expect(unsure).toMatchObject({ hardcover_book_id: 1, confirmed: 0 })

    await clearReading(db)
    await stat('k', { title: 'dune_final.epub', author: null })
    const [sure] = await scan(hardcover, async () => ({ index: 1, confidence: 'high' }))
    expect(sure).toMatchObject({ hardcover_book_id: 2, confirmed: 1 })
  })

  test('falls back to the sparse hit when the full book cannot be fetched, and completes it next run', async () => {
    await stat('k')
    let fetchable = false
    const hardcover = fakeHardcover({
      searchBook: async () => [searchHit({ hardcoverBookId: 7 })],
      fetchBook: async (id) => {
        if (!fetchable) throw new Error('timeout')
        return bookDetail({ hardcoverBookId: id, slug: 'dune', pages: 500 })
      },
    })

    await scan(hardcover)
    const [sparse] = await db.select().from(book)
    expect(sparse).toMatchObject({ hardcover_book_id: 7, slug: null, pages: null, title: 'Dune' })

    fetchable = true
    await scan(hardcover)
    const [full] = await db.select().from(book)
    expect(full).toMatchObject({ hardcover_book_id: 7, slug: 'dune', pages: 500 })
  })

  test('one failing book does not stop the others', async () => {
    await stat('a', { title: 'A' })
    await stat('b', { title: 'B' })
    const hardcover = fakeHardcover({
      searchBook: async ({ title }) => {
        if (title === 'A') throw new Error('search failed')
        return [searchHit({ hardcoverBookId: 2, title: 'B', authors: ['Frank Herbert'] })]
      },
      fetchBook: async (id) => bookDetail({ hardcoverBookId: id, title: 'B' }),
    })

    const maps = await scan(hardcover)

    expect(maps.map((m) => [m.book_key, m.hardcover_book_id])).toEqual([['b', 2]])
  })
})

describe('the sync job', () => {
  test('pulls the stats before the shelf, and asks for a shelf push after', async () => {
    const order: string[] = []
    const readingLink = fakeReadingLink({
      pullStats: async () => {
        order.push('pull')
        return true
      },
    })
    const hardcover = fakeHardcover({
      myShelf: async () => {
        order.push('shelf')
        return [shelfBook()]
      },
    })

    const result = await deps({ hardcover, readingLink }).readingJobs.sync()

    expect(result).toEqual({ upserted: 1, errors: 0 })
    expect(order).toEqual(['pull', 'shelf'])
    expect(readingLink.pushes).toBe(1)
  })
})
