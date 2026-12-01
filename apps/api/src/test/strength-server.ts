import { createStrengthStores } from '../adapters/strength-postgres.js'
import { db } from '../db/index.js'
import { parseEnv } from '../env.js'
import type { AppDeps } from '../ports/deps.js'
import { fakeDeps } from '../ports/fakes.js'

/** Deps whose strength stores are the Postgres adapters on the run's `DATABASE_URL`, for `*.server.test.ts`. */
export const strengthServerDeps = (): AppDeps =>
  fakeDeps({ config: parseEnv(Bun.env), db, ...createStrengthStores(db) })
