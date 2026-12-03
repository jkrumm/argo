import { afterEach, describe, expect, it } from 'bun:test'
import { freePort, until } from 'basalt-server/test'

// The real entry on the run's database: environment, telemetry, migration, composition, listen, jobs, then the
// drain. index.test.ts covers a boot that fails; basalt-server tests the lifecycle itself.

let child: ReturnType<typeof Bun.spawn> | undefined
afterEach(() => child?.kill('SIGKILL'))

describe('the API entry', () => {
  it('boots, serves, and exits 0 after SIGTERM', async () => {
    const port = await freePort()
    const base = `http://127.0.0.1:${port}`
    child = Bun.spawn(['bun', 'src/index.ts'], {
      cwd: new URL('..', import.meta.url).pathname,
      env: {
        ...process.env,
        PORT: String(port),
        HOST: '127.0.0.1',
        CRONS_ENABLED: 'false',
        GIT_SHA: 'boot-test',
        OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:1',
      },
      stdout: 'ignore',
      stderr: 'ignore',
    })

    const health = await until(
      async () => {
        const response = await fetch(`${base}/health`).catch(() => undefined)
        return response?.ok ? response.json() : undefined
      },
      'the API to answer /health',
      30_000,
    )
    expect(health).toEqual({ status: 'ok', version: 'boot-test', reasons: [] })
    expect((await fetch(`${base}/uptime-kuma/monitors`)).status).toBe(401)

    child.kill('SIGTERM')
    expect(await child.exited).toBe(0)
  }, 60_000)
})
