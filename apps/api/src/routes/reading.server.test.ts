import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { createApp } from '../app.js'
import { runMigrations } from '../db/index.js'
import { book, bookSyncMap, readingStat, userBook } from '../db/schema.js'
import { FAKE_API_SECRET, fakeDeps, fakeHardcover } from '../ports/fakes.js'
import { clearReading, openTestDatabase, shelfBook } from '../test/reading-seed.js'

const database = openTestDatabase()
const { db } = database

beforeAll(async () => {
  await runMigrations()
})
beforeEach(() => clearReading(db))
afterAll(() => database.client.end({ timeout: 3 }))

const request = (overrides: Parameters<typeof fakeDeps>[0], path: string, init: RequestInit = {}) =>
  createApp(fakeDeps({ db, ...overrides })).handle(
    new Request(`http://localhost${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${FAKE_API_SECRET}`,
        'content-type': 'application/json',
      },
    }),
  )

const seedStat = (bookKey: string, over: Partial<typeof readingStat.$inferInsert> = {}) =>
  db.insert(readingStat).values({
    book_key: bookKey,
    title: 'Dune',
    author: 'Frank Herbert',
    total_read_seconds: 3600,
    pages_read: 100,
    current_percent: 40,
    sessions: 3,
    last_read_at: '2026-02-01T10:00:00.000Z',
    ...over,
  })

describe('GET /reading', () => {
  test('answers the shelf, newest update first, with the summary and the confirmed stats only', async () => {
    const hardcover = fakeHardcover({
      myShelf: async () => [
        shelfBook({ hardcoverUserBookId: 1, hardcoverBookId: 11, title: 'Read A', rating: 4 }),
        shelfBook({
          hardcoverUserBookId: 2,
          hardcoverBookId: 12,
          title: 'Reading B',
          statusId: 2,
          rating: null,
          hardcoverUpdatedAt: '2026-03-01T00:00:00.000Z',
        }),
        shelfBook({
          hardcoverUserBookId: 3,
          hardcoverBookId: 13,
          title: 'Wanted C',
          statusId: 1,
          rating: 5,
          hardcoverUpdatedAt: '2026-01-01T00:00:00.000Z',
        }),
      ],
    })
    await request({ hardcover }, '/reading/sync', { method: 'POST' })
    await seedStat('confirmed')
    await seedStat('unconfirmed')
    await db.insert(bookSyncMap).values([
      { book_key: 'confirmed', hardcover_book_id: 12, confirmed: 1 },
      { book_key: 'unconfirmed', hardcover_book_id: 11, confirmed: 0 },
    ])

    const res = await request({}, '/reading')
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      summary: Record<string, number | null>
      shelf: Array<{ title: string; status: string; stats: unknown }>
    }
    expect(body.summary).toEqual({
      total: 3,
      wantToRead: 1,
      currentlyReading: 1,
      read: 1,
      paused: 0,
      dnf: 0,
      ratedCount: 2,
      avgRating: 4.5,
    })
    expect(body.shelf.map((s) => [s.title, s.status])).toEqual([
      ['Reading B', 'Currently Reading'],
      ['Read A', 'Read'],
      ['Wanted C', 'Want to Read'],
    ])
    expect(body.shelf[0]?.stats).toEqual({
      totalReadSeconds: 3600,
      pagesRead: 100,
      currentPercent: 40,
      sessions: 3,
      lastReadAt: '2026-02-01 10:00:00+00', // as Postgres prints it: the wire has always carried this form
    })
    expect(body.shelf[1]?.stats).toBeNull()
  })

  test('an empty shelf has a zero summary and a null average', async () => {
    const body = await (await request({}, '/reading')).json()
    expect(body).toEqual({
      summary: {
        total: 0,
        wantToRead: 0,
        currentlyReading: 0,
        read: 0,
        paused: 0,
        dnf: 0,
        ratedCount: 0,
        avgRating: null,
      },
      shelf: [],
    })
  })

  test('pulls the stats first, so the answer carries what the homelab just reported', async () => {
    let pulled = 0
    const readingLink = {
      pullStats: async () => true,
      pushShelf: () => {},
      pullForPageOpen: async () => {
        pulled++
        await db.insert(book).values({ hardcover_book_id: 5, title: 'T' })
        await db.insert(userBook).values({
          hardcover_user_book_id: 5,
          hardcover_book_id: 5,
          status_id: 2,
        })
      },
    }
    const body = (await (await request({ readingLink }, '/reading')).json()) as {
      shelf: unknown[]
    }
    expect(pulled).toBe(1)
    expect(body.shelf).toHaveLength(1)
  })
})

describe('GET /reading/unmatched', () => {
  test('lists the unconfirmed maps with their candidate, newest read first', async () => {
    await db.insert(book).values({
      hardcover_book_id: 1,
      title: 'Dune',
      authors: ['Frank Herbert'],
      cover_url: 'https://img.example/d.jpg',
    })
    await seedStat('older', { last_read_at: '2026-01-01T00:00:00.000Z', title: null, author: null })
    await seedStat('newer')
    await seedStat('done')
    await db.insert(bookSyncMap).values([
      { book_key: 'older', hardcover_book_id: null, confirmed: 0 },
      { book_key: 'newer', hardcover_book_id: 1, confirmed: 0 },
      { book_key: 'done', hardcover_book_id: 1, confirmed: 1 },
    ])

    const body = await (await request({}, '/reading/unmatched')).json()
    expect(body).toEqual({
      unmatched: [
        {
          bookKey: 'newer',
          readingTitle: 'Dune',
          readingAuthor: 'Frank Herbert',
          currentPercent: 40,
          candidateBookId: 1,
          candidateTitle: 'Dune',
          candidateAuthors: ['Frank Herbert'],
          candidateCoverUrl: 'https://img.example/d.jpg',
        },
        {
          bookKey: 'older',
          readingTitle: null,
          readingAuthor: null,
          currentPercent: 40,
          candidateBookId: null,
          candidateTitle: null,
          candidateAuthors: [],
          candidateCoverUrl: null,
        },
      ],
    })
  })
})

describe('POST /reading/match', () => {
  const confirm = (bookKey: string) =>
    request({}, '/reading/match', { method: 'POST', body: JSON.stringify({ bookKey }) })

  test('confirms the candidate and stamps the update time from the clock', async () => {
    await seedStat('k')
    await db.insert(book).values({ hardcover_book_id: 1, title: 'Dune' })
    await db.insert(bookSyncMap).values({ book_key: 'k', hardcover_book_id: 1, confirmed: 0 })

    const res = await confirm('k')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ confirmed: true, bookKey: 'k' })
    const [row] = await db.select().from(bookSyncMap).where(eq(bookSyncMap.book_key, 'k'))
    expect(row?.confirmed).toBe(1)
    expect(new Date(row?.updated_at ?? '').toISOString()).toBe('2026-01-01T00:00:00.000Z')
  })

  test('answers 404 for an unknown key and for a key with no candidate, and writes nothing', async () => {
    await seedStat('none')
    await db.insert(bookSyncMap).values({ book_key: 'none', hardcover_book_id: null, confirmed: 0 })

    for (const key of ['missing', 'none']) {
      const res = await confirm(key)
      expect(res.status).toBe(404)
      expect(await res.json()).toEqual({
        confirmed: false,
        bookKey: key,
        error: 'No candidate found for this bookKey',
      })
    }
    const [row] = await db.select().from(bookSyncMap).where(eq(bookSyncMap.book_key, 'none'))
    expect(row?.confirmed).toBe(0)
  })
})

describe('POST /reading/sync', () => {
  test('writes the book and the shelf entry of every pulled row, and a second run changes nothing', async () => {
    const hardcover = fakeHardcover({
      myShelf: async () => [
        shelfBook({ hardcoverUserBookId: 1, hardcoverBookId: 11, hasReview: true }),
        shelfBook({ hardcoverUserBookId: 2, hardcoverBookId: 12, title: 'Other', slug: null }),
      ],
    })

    for (let run = 0; run < 2; run++) {
      const res = await request({ hardcover }, '/reading/sync', { method: 'POST' })
      expect(await res.json()).toEqual({ upserted: 2, errors: 0 })
    }

    const books = await db.select().from(book).orderBy(book.hardcover_book_id)
    expect(books.map((b) => [b.hardcover_book_id, b.title, b.slug, b.authors])).toEqual([
      [11, 'Dune', 'dune', ['Frank Herbert']],
      [12, 'Other', null, ['Frank Herbert']],
    ])
    const entries = await db.select().from(userBook).orderBy(userBook.hardcover_user_book_id)
    expect(
      entries.map((e) => [
        e.hardcover_user_book_id,
        e.hardcover_book_id,
        e.status_id,
        e.has_review,
      ]),
    ).toEqual([
      [1, 11, 3, 1],
      [2, 12, 3, 0],
    ])
    expect(entries[0]).toMatchObject({
      rating: 4.5,
      first_started_reading_date: '2026-01-02',
      first_read_date: '2026-01-20',
      date_added: '2026-01-01',
    })
    expect(new Date(entries[0]?.synced_at ?? '').toISOString()).toBe('2026-01-01T00:00:00.000Z')
  })

  test('a failing Hardcover leaves the stored shelf as it was and counts one error', async () => {
    await db.insert(book).values({ hardcover_book_id: 11, title: 'Kept' })
    const hardcover = fakeHardcover({
      myShelf: async () => {
        throw new Error('down')
      },
    })
    const res = await request({ hardcover }, '/reading/sync', { method: 'POST' })
    expect(await res.json()).toEqual({ upserted: 0, errors: 1 })
    expect(await db.select().from(userBook)).toHaveLength(0)
    expect(await db.select().from(book)).toHaveLength(1)
  })
})
