import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { runMigrations } from '../db/index.js'
import { readingStat } from '../db/schema.js'
import { createBookStore } from './book-store.js'
import { createReadingLink } from './reading-store.js'
import { clearReading, openTestDatabase, shelfBook } from '../test/reading-seed.js'

// The homelab link on a real database: the commands are faked, the rows are real.

const database = openTestDatabase()
const { db } = database
const books = createBookStore(db)

beforeAll(async () => {
  await runMigrations()
})
beforeEach(() => clearReading(db))
afterAll(() => database.client.end({ timeout: 3 }))

type Run = (argv: string[], opts: { stdin?: string; timeoutMs: number }) => Promise<string>

const silent = { debug() {}, info() {}, warn() {}, error() {} }
const warnings: string[] = []
const log = { ...silent, warn: (m: string) => void warnings.push(m) }
const clock = () => new Date('2026-02-02T00:00:00.000Z')

const link = (over: { statsCmd?: string; sinkCmd?: string; run?: Run }) =>
  createReadingLink({
    statsCmd: over.statsCmd ?? 'pull-stats --json',
    sinkCmd: over.sinkCmd ?? 'push-shelf',
    books,
    clock,
    log,
    ...(over.run ? { run: over.run } : {}),
  })

const STATS = JSON.stringify({
  stats: [
    { bookKey: 'a', title: 'A', totalReadSeconds: 60, sessions: 1, currentPercent: 5.5 },
    { bookKey: 'a', title: 'A2', totalReadSeconds: 120 },
    { bookKey: 'b' },
  ],
})

describe('pullStats', () => {
  test('stores the pulled rows, one per key (the last wins), stamped from the clock', async () => {
    const calls: string[][] = []
    const readingLink = link({
      run: async (argv) => {
        calls.push(argv)
        return STATS
      },
    })

    expect(await readingLink.pullStats()).toBe(true)

    expect(calls).toEqual([['pull-stats', '--json']])
    const rows = await db.select().from(readingStat).orderBy(readingStat.book_key)
    expect(rows.map((r) => [r.book_key, r.title, r.total_read_seconds, r.current_percent])).toEqual(
      [
        ['a', 'A2', 120, 0],
        ['b', null, 0, 0],
      ],
    )
    expect(new Date(rows[0]?.synced_at ?? '').toISOString()).toBe('2026-02-02T00:00:00.000Z')
  })

  test('is false and stores nothing when the command is unset, fails or prints a bad body', async () => {
    expect(await link({ statsCmd: '' }).pullStats()).toBe(false)
    expect(
      await link({
        run: async () => {
          throw new Error('exit 1')
        },
      }).pullStats(),
    ).toBe(false)
    expect(await link({ run: async () => 'not json' }).pullStats()).toBe(false)
    expect(await db.select().from(readingStat)).toHaveLength(0)
    expect(warnings.filter((w) => w.startsWith('[reading] stats pull failed'))).toHaveLength(2)
  })

  test('concurrent pulls share one command run', async () => {
    let runs = 0
    const readingLink = link({
      run: async () => {
        runs++
        await Bun.sleep(20)
        return STATS
      },
    })
    await Promise.all([readingLink.pullStats(), readingLink.pullStats()])
    expect(runs).toBe(1)
  })
})

describe('pushShelf', () => {
  test('pipes the exact body of GET /reading into the sink command', async () => {
    await books.upsertBook(shelfBook(), '2026-02-02T00:00:00.000Z')
    await books.upsertUserBooks([shelfBook()], '2026-02-02T00:00:00.000Z')
    const sent = Promise.withResolvers<{ argv: string[]; stdin?: string }>()
    const readingLink = link({
      run: async (argv, opts) => {
        sent.resolve({ argv, ...(opts.stdin === undefined ? {} : { stdin: opts.stdin }) })
        return ''
      },
    })

    readingLink.pushShelf()

    const { argv, stdin } = await sent.promise
    expect(argv).toEqual(['push-shelf'])
    const body = JSON.parse(stdin ?? '') as {
      summary: { total: number }
      shelf: Array<{ title: string }>
    }
    expect(body.summary.total).toBe(1)
    expect(body.shelf[0]?.title).toBe('Dune')
  })

  test('does nothing without a sink command', async () => {
    let runs = 0
    link({
      sinkCmd: '',
      run: async () => {
        runs++
        return ''
      },
    }).pushShelf()
    await Bun.sleep(30)
    expect(runs).toBe(0)
  })
})

describe('pullForPageOpen', () => {
  test('pulls once per interval and pushes the shelf when it pulled', async () => {
    const runs: string[] = []
    const readingLink = link({
      run: async (argv) => {
        runs.push(argv[0] ?? '')
        return argv[0] === 'pull-stats' ? STATS : ''
      },
    })

    await readingLink.pullForPageOpen()
    await readingLink.pullForPageOpen() // inside the interval: throttled
    await Bun.sleep(50)

    expect(runs).toEqual(['pull-stats', 'push-shelf'])
  })
})
