import { afterAll, beforeAll } from 'bun:test'
import { startTestDatabase } from 'basalt-server/test'
import postgres from 'postgres'
import { createDb, runMigrations, type Database, type Db } from '../db/index.js'

/**
 * The Postgres of the server tier (`*.server.test.ts`): one database per test file on the run's private cluster
 * (`startTestDatabase` of basalt-server/test). It holds schema `argo`, which the file's own `runMigrations` fills,
 * and schema `usage`, which usage-tracker owns in production, from the committed fixture. `scripts/gen-usage-fixture.sh`
 * rebuilds the fixture.
 */
const USAGE_FIXTURE = new URL('./fixtures/usage-schema.sql', import.meta.url)

/** A `COPY <table> (<columns>) FROM stdin;` statement of a plain-format dump, up to its `\.` line. */
const COPY_BLOCK = /^(COPY [^\n]+ FROM stdin;)\n([\s\S]*?)^\\\.$\n/gm

export type ServerDatabase = {
  /** the URL of the database as its owner, `search_path` already `argo` */
  readonly url: string
  /** drops the database; the cluster stays until the run ends */
  stop(): Promise<void>
}

/** Replays a plain-format `pg_dump`: its statements as one simple query, and each `COPY` block through the wire. */
async function loadDump(url: string, dump: string): Promise<void> {
  const sql = postgres(url, { max: 1 })
  try {
    let from = 0
    for (const block of dump.matchAll(COPY_BLOCK)) {
      const [whole, statement = '', rows = ''] = block
      await sql.unsafe(dump.slice(from, block.index))
      const copy = await sql.unsafe(statement).writable()
      copy.end(rows)
      await new Promise((resolve, reject) => copy.once('finish', resolve).once('error', reject))
      from = block.index + whole.length
    }
    await sql.unsafe(dump.slice(from))
  } finally {
    await sql.end({ timeout: 3 })
  }
}

/** A new database with the `argo` schema (the app role runs with `search_path=argo`) and the `usage` schema. */
export async function startServerDatabase(): Promise<ServerDatabase> {
  const database = await startTestDatabase()
  try {
    const admin = postgres(database.url, { max: 1 })
    try {
      await admin.unsafe('CREATE SCHEMA argo')
      const name = new URL(database.url).pathname.slice(1)
      await admin.unsafe(`ALTER DATABASE "${name}" SET search_path = argo`)
      // UTC is what the production server uses; the cluster would take the host's zone.
      await admin.unsafe(`ALTER DATABASE "${name}" SET timezone = 'UTC'`)
    } finally {
      await admin.end({ timeout: 3 })
    }
    await loadDump(database.url, await Bun.file(USAGE_FIXTURE).text())
  } catch (error) {
    await database.stop()
    throw error
  }
  return database
}

/** An object that forwards to the one `open()` returns, so a test file can name it before its `beforeAll` has run. */
function forwardingTo<T extends object>(open: () => T): T {
  return new Proxy(function () {} as unknown as T, {
    get(_, key) {
      const target = open()
      const value: unknown = Reflect.get(target, key, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

/**
 * The file's database, migrated, as the drizzle `Db` the app takes. Call it once at the top of a
 * `*.server.test.ts`: the hooks it registers start the database before the file's tests and drop it after
 * them, so a file's `afterAll` that writes to it runs too late and has no work to do.
 */
export function useServerDatabase(): Db {
  let database: ServerDatabase | undefined
  let connection: Database | undefined
  beforeAll(async () => {
    database = await startServerDatabase()
    await runMigrations(database.url)
    connection = createDb(database.url)
  }, 60_000)
  afterAll(async () => {
    await connection?.client.end({ timeout: 3 })
    await database?.stop()
  })
  return forwardingTo(() => {
    if (!connection)
      throw new Error('the server database is not open: use it inside a test or hook')
    return connection.db
  })
}
