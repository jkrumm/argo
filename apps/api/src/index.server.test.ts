import { afterEach, describe, expect, it } from 'bun:test'

// The real entry on the run's database: environment, telemetry, migration, composition, listen, jobs, then the
// drain. lib/lifecycle.test.ts covers the failing boot and the drain steps with fakes.

let child: ReturnType<typeof Bun.spawn> | undefined
afterEach(() => child?.kill('SIGKILL'))

async function freePort(): Promise<number> {
  const probe = Bun.serve({ port: 0, fetch: () => new Response() })
  const { port } = probe
  await probe.stop(true)
  return port as number
}

async function until<T>(read: () => Promise<T | undefined>, ms: number): Promise<T> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    const value = await read().catch(() => undefined)
    if (value !== undefined) return value
    await Bun.sleep(100)
  }
  throw new Error(`not ready after ${ms} ms`)
}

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

    const health = await until(async () => {
      const response = await fetch(`${base}/health`)
      return response.ok ? response.json() : undefined
    }, 30_000)
    expect(health).toEqual({ status: 'ok', version: 'boot-test', reasons: [] })
    expect((await fetch(`${base}/uptime-kuma/monitors`)).status).toBe(401)

    child.kill('SIGTERM')
    expect(await child.exited).toBe(0)
  }, 60_000)
})
