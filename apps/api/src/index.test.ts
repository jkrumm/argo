import { describe, expect, it } from 'bun:test'

// The real entry with a database that refuses the connection: the migration boot step fails and the process ends 1.
// index.server.test.ts covers the boot that works and the drain on SIGTERM; basalt-server tests the lifecycle itself.
describe('the API entry', () => {
  it('ends with a non-zero exit when a migration fails', async () => {
    // Port 1 refuses the connection, so runMigrations() throws. The OTLP endpoint is a sink that answers 200:
    // an unreachable one makes the exporter retry until its shutdown bound, which would be the whole test.
    const otlp = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('{}') })
    const proc = Bun.spawn(['bun', 'src/index.ts'], {
      cwd: new URL('..', import.meta.url).pathname,
      env: {
        ...process.env,
        DATABASE_URL: 'postgres://argo:x@127.0.0.1:1/shared',
        API_SECRET: 'test-secret',
        OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${otlp.port}`,
        CRONS_ENABLED: 'false',
        PORT: '0',
      },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [code, stdout, stderr] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ])
    await otlp.stop(true)
    expect(code).toBe(1)
    expect(stderr).toContain('boot failed at "migrations"')
    expect(stdout).not.toContain('api running')
  }, 30_000)
})
