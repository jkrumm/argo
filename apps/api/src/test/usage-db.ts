import { Elysia } from 'elysia'
import { createUsageSource } from '../adapters/usage-source.js'
import { createDb, runMigrations as migrate } from '../db/index.js'
import { parseEnv } from '../env.js'
import { createUsageRoutes } from '../routes/usage.js'
import { fakeDeps } from '../ports/fakes.js'

/**
 * The Postgres side of the usage tests (`*.server.test.ts`): the run's own database from `DATABASE_URL`
 * (scripts/test.sh), the real `UsageSource` over it, and the usage routes mounted on those deps. The
 * seeders (test/usage-seed.ts) write through `db`; the app reads through the port.
 */
const config = parseEnv(Bun.env)

export const { db } = createDb(config.DATABASE_URL)

export const usageSource = createUsageSource(db)

export const runMigrations = () => migrate(config.DATABASE_URL)

/** `/usage/*` on the real source, without the auth guard (`createApp` has its own tests). */
export const usageApp = () =>
  new Elysia().use(
    createUsageRoutes(fakeDeps({ config, db, usage: usageSource, clock: () => new Date() })),
  )
