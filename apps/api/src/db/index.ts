import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import { instrumentDrizzleClient } from '@kubiks/otel-drizzle'
import * as schema from './schema.js'
import { env } from '../env.js'

// Server-side limits of every session this process opens (milliseconds).
const SESSION_LIMITS = {
  application_name: 'argo-api',
  statement_timeout: 30_000,
  lock_timeout: 10_000,
  idle_in_transaction_session_timeout: 60_000,
}

/** The role's limit is 20 (AGENTS.md); the rest is for psql, `db:sync` and a dev server. */
const POOL_MAX = 10

export function createDb(databaseUrl: string) {
  const url = connectionUrl(databaseUrl)
  const client = postgres(url, { max: POOL_MAX, connection: SESSION_LIMITS })
  // OTel-instrumented Drizzle — emits CLIENT spans per query with db.statement,
  // db.operation, durations. Idempotent; safe to wrap once per instance.
  const db = instrumentDrizzleClient(drizzle(client, { schema }), { dbSystem: 'postgresql' })
  return { client, db }
}

export type Database = ReturnType<typeof createDb>
export type Db = Database['db']

// Strip ?schema= / ?search_path= params — postgres.js does not understand them;
// pgSchema() handles schema qualification at the query level.
function connectionUrl(databaseUrl: string): string {
  return databaseUrl.replace(/[?&](?:schema|search_path)=[^&]*/g, '').replace(/[?&]$/, '')
}

// Compatibility, deleted by the last group row: modules that have not moved to `deps.db` import `db` and
// `client`. Both are the one pool of this process, opened on first use, so importing needs no DATABASE_URL.
let shared: Database | undefined
const sharedDatabase = () => (shared ??= createDb(env.DATABASE_URL))

/** The composition root hands its pool to those modules, so the process has one. */
export function adoptDatabase(database: Database): void {
  if (shared) throw new Error('a database pool is already open in this process')
  shared = database
}

function onFirstUse<T>(open: () => T): T {
  return new Proxy(function () {} as unknown as object, {
    get(_, key) {
      const target = open() as object
      const value: unknown = Reflect.get(target, key, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
    apply: (_, thisArg, args) => Reflect.apply(open() as () => unknown, thisArg, args),
  }) as T
}

export const client: Database['client'] = onFirstUse(() => sharedDatabase().client)
export const db: Db = onFirstUse(() => sharedDatabase().db)

// Resolve the migrations folder relative to this source file so it works
// regardless of the process CWD (local dev runs with --cwd apps/api; the
// production container's CMD runs from /app).
const moduleDir = dirname(fileURLToPath(import.meta.url))
const migrationsFolder = join(moduleDir, '../../drizzle')

/** Arbitrary constant key for the boot-migration advisory lock. */
const MIGRATION_LOCK_KEY = 4_040_731

export async function runMigrations(databaseUrl: string = env.DATABASE_URL): Promise<void> {
  const migrationClient = postgres(connectionUrl(databaseUrl), {
    max: 1,
    connection: SESSION_LIMITS,
  })
  try {
    // Serialise concurrent boots (deploy overlap, test workers): the second waits, then finds nothing to apply.
    // The limits are off for that wait only: it lasts as long as the other boot's migrations.
    await migrationClient`SET lock_timeout = 0`
    await migrationClient`SET statement_timeout = 0`
    await migrationClient`SELECT pg_advisory_lock(${MIGRATION_LOCK_KEY})`
    await migrationClient`RESET lock_timeout`
    await migrationClient`RESET statement_timeout`
    await migrate(drizzle(migrationClient), { migrationsFolder, migrationsSchema: 'argo' })

    // Seed reference exercises (idempotent), on the migration connection: the pool is not composed yet.
    const seed = drizzle(migrationClient)
    await seed
      .insert(schema.exercises)
      .values([
        {
          id: 'bench_press',
          name: 'Bench Press',
          category: 'push',
          muscle_group: 'chest',
          is_bodyweight: 0,
          display_order: 1,
        },
        {
          id: 'squat',
          name: 'Squat',
          category: 'legs',
          muscle_group: 'quads',
          is_bodyweight: 0,
          display_order: 2,
        },
        {
          id: 'deadlift',
          name: 'Deadlift',
          category: 'hinge',
          muscle_group: 'posterior',
          is_bodyweight: 0,
          display_order: 3,
        },
        {
          id: 'pull_ups',
          name: 'Pull-ups',
          category: 'pull',
          muscle_group: 'back',
          is_bodyweight: 1,
          display_order: 4,
        },
      ])
      .onConflictDoNothing()

    // Ensure sync_control singleton row exists
    await seed.insert(schema.syncControl).values({ id: 1 }).onConflictDoNothing()
  } finally {
    await migrationClient`SELECT pg_advisory_unlock(${MIGRATION_LOCK_KEY})`.catch(() => undefined)
    await migrationClient.end()
  }
}
