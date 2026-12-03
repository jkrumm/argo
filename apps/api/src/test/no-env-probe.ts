// fallow-ignore-file unused-file
// Spawned by app.test.ts with no variable but PATH: proves the root imports and builds without an environment.
import { buildSpec, SPEC_PATH, specDifference } from '../../scripts/spec.js'
import { createHealth } from 'basalt-server/lifecycle'
import { createApp } from '../app.js'
import { FAKE_API_SECRET, fakeConfig, fakeDeps } from '../ports/fakes.js'

const app = createApp(fakeDeps({ config: fakeConfig(), health: createHealth('probe-sha') }))
const get = (path: string, token?: string) =>
  app.handle(
    new Request(`http://localhost${path}`, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    }),
  )

const health = await get('/health')
const result = {
  variables: ['DATABASE_URL', 'API_SECRET'].filter((name) => Bun.env[name] !== undefined),
  health: await health.json(),
  withoutToken: (await get('/uptime-kuma/monitors')).status,
  withToken: (await get('/uptime-kuma/monitors', FAKE_API_SECRET)).status,
  // The spec stays in this process: it is 0.8 MB, and a pipe is not drained when the process exits.
  specDifference: specDifference(await Bun.file(SPEC_PATH).text(), await buildSpec()),
}
await Bun.write(Bun.stdout, `RESULT ${JSON.stringify(result)}\n`)
process.exit(0)
