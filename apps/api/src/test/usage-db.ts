import { Elysia } from 'elysia'
import type { Db } from '../db/index.js'
import { createUsageRoutes } from '../routes/usage.js'
import { fakeDeps } from '../ports/fakes.js'
import { createUsageSource } from '../adapters/usage-source.js'

/** `/usage/*` on the real source over the file's database, without the auth guard (`createApp` has its own tests). */
export const usageApp = (db: Db) =>
  new Elysia().use(
    createUsageRoutes(fakeDeps({ db, usage: createUsageSource(db), clock: () => new Date() })),
  )
