// fallow-ignore-file unused-file
// Spawned by app.test.ts with no variable but PATH: proves the root imports and builds without an environment.
import { createApp } from '../app.js'
import { FAKE_API_SECRET, fakeConfig, fakeDeps } from '../ports/fakes.js'

const app = createApp(fakeDeps({ config: { ...fakeConfig(), GIT_SHA: 'probe-sha' } }))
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
  spec: await (await get('/openapi/json')).json(),
}
process.stdout.write(`RESULT ${JSON.stringify(result)}\n`)
process.exit(0)
