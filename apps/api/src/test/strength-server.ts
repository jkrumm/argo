import { createStrengthStores } from '../adapters/strength-postgres.js'
import type { Db } from '../db/index.js'
import type { AppDeps } from '../ports/deps.js'
import { fakeDeps } from '../ports/fakes.js'

/** Deps whose strength stores are the Postgres adapters on the file's database, for `*.server.test.ts`. */
export const strengthServerDeps = (db: Db): AppDeps => fakeDeps({ db, ...createStrengthStores(db) })
