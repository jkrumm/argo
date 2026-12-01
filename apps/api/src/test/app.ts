import { createApp } from '../app.js'
import { parseEnv } from '../env.js'
import { fakeDeps } from '../ports/fakes.js'

/**
 * The app on the test run's environment, for route tests whose group still reads the singletons (`db`,
 * `env`). A group that has moved passes its fakes to `createApp` instead; the last one deletes this file.
 */
export const app = createApp(fakeDeps({ config: parseEnv(Bun.env) }))
