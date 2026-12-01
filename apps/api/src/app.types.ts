import { createApp } from './app.js'
import { fakeDeps } from './ports/fakes.js'

// The Eden type of the app. It is read off a built instance and never run: this file is only ever
// imported with `import type` (erased). `ReturnType<typeof createApp>` does not work, because TypeScript
// stops it with TS2589 (instantiation too deep) — as it did for `buildApp` before the root took deps.
const typeSource = createApp(fakeDeps())

export type App = typeof typeSource
