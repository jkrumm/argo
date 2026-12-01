import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import { instrumentDrizzleClient } from '@kubiks/otel-drizzle'
import * as schema from './schema.js'
import { env } from '../env.js'

// Strip ?schema= / ?search_path= params — postgres.js does not understand them;
// pgSchema() handles schema qualification at the query level.
const DATABASE_URL = env.DATABASE_URL.replace(/[?&](?:schema|search_path)=[^&]*/g, '').replace(
  /[?&]$/,
  '',
)

// Server-side limits of every session this process opens (milliseconds).
const SESSION_LIMITS = {
  application_name: 'argo-api',
  statement_timeout: 30_000,
  lock_timeout: 10_000,
  idle_in_transaction_session_timeout: 60_000,
}

/** The role's limit is 20 (AGENTS.md); the rest is for psql, `db:sync` and a dev server. */
const POOL_MAX = 10

export const client = postgres(DATABASE_URL, { max: POOL_MAX, connection: SESSION_LIMITS })
// OTel-instrumented Drizzle — emits CLIENT spans per query with db.statement,
// db.operation, durations. Idempotent; safe to wrap once at module load.
export const db = instrumentDrizzleClient(drizzle(client, { schema }), {
  dbSystem: 'postgresql',
})

// Resolve the migrations folder relative to this source file so it works
// regardless of the process CWD (local dev runs with --cwd apps/api; the
// production container's CMD runs from /app).
const moduleDir = dirname(fileURLToPath(import.meta.url))
const migrationsFolder = join(moduleDir, '../../drizzle')

/** Arbitrary constant key for the boot-migration advisory lock. */
const MIGRATION_LOCK_KEY = 4_040_731

export async function runMigrations(): Promise<void> {
  const migrationClient = postgres(DATABASE_URL, { max: 1, connection: SESSION_LIMITS })
  try {
    // Serialise concurrent boots (deploy overlap, test workers): the second waits, then finds nothing to apply.
    // The limits are off for that wait only: it lasts as long as the other boot's migrations.
    await migrationClient`SET lock_timeout = 0`
    await migrationClient`SET statement_timeout = 0`
    await migrationClient`SELECT pg_advisory_lock(${MIGRATION_LOCK_KEY})`
    await migrationClient`RESET lock_timeout`
    await migrationClient`RESET statement_timeout`
    await migrate(drizzle(migrationClient), { migrationsFolder, migrationsSchema: 'argo' })

    // Seed reference exercises (idempotent)
    await db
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
    await db.insert(schema.syncControl).values({ id: 1 }).onConflictDoNothing()
  } finally {
    await migrationClient`SELECT pg_advisory_unlock(${MIGRATION_LOCK_KEY})`.catch(() => undefined)
    await migrationClient.end()
  }
}
