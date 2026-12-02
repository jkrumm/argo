import { describe, expect, it } from 'bun:test'
import { bootOrExit, createShutdown, type ShutdownDeps } from './lifecycle.js'

function fakes(overrides: Partial<ShutdownDeps> = {}) {
  const calls: string[] = []
  const deps: ShutdownDeps = {
    server: {
      stop: (force) => {
        calls.push(force ? 'server.stop(force)' : 'server.stop')
      },
    },
    stopCrons: () => void calls.push('crons'),
    stopUptimeKuma: async () => void calls.push('kuma'),
    flushTelemetry: async () => void calls.push('flush'),
    closeDatabase: async () => void calls.push('database'),
    exit: (code) => void calls.push(`exit ${code}`),
    log: { info: () => {}, warn: () => {}, error: () => {} },
    ...overrides,
  }
  return { calls, deps }
}

describe('createShutdown', () => {
  it('stops accepting, stops the jobs, flushes, closes the pool and exits 0', async () => {
    const { calls, deps } = fakes()
    await createShutdown(deps)('SIGTERM')
    expect(calls).toEqual(['server.stop', 'crons', 'kuma', 'flush', 'database', 'exit 0'])
  })

  it('drains once when a second signal arrives', async () => {
    const { calls, deps } = fakes()
    const shutdown = createShutdown(deps)
    await Promise.all([shutdown('SIGTERM'), shutdown('SIGINT')])
    expect(calls.filter((c) => c === 'database')).toHaveLength(1)
    expect(calls.filter((c) => c === 'exit 0')).toHaveLength(1)
  })

  it('flushes only after the open requests have ended', async () => {
    const open = Promise.withResolvers<void>()
    const { calls, deps } = fakes({ server: { stop: () => open.promise } })
    const done = createShutdown(deps)('SIGTERM')
    await Bun.sleep(10)
    expect(calls).toEqual(['crons', 'kuma'])
    open.resolve()
    await done
    expect(calls).toEqual(['crons', 'kuma', 'flush', 'database', 'exit 0'])
  })

  it('cuts the open connections when the drain takes too long', async () => {
    const calls: string[] = []
    const { deps } = fakes({
      server: {
        stop: (force) => {
          if (!force) return new Promise(() => {})
          calls.push('forced')
          return undefined
        },
      },
      flushTelemetry: () => void calls.push('flush'),
      drainTimeoutMs: 10,
    })
    await createShutdown(deps)('SIGTERM')
    expect(calls).toEqual(['forced', 'flush'])
  })

  it('still closes the pool when an earlier step throws', async () => {
    const { calls, deps } = fakes({
      flushTelemetry: () => {
        throw new Error('collector gone')
      },
    })
    await createShutdown(deps)('SIGTERM')
    expect(calls.slice(-2)).toEqual(['database', 'exit 0'])
  })

  it('exits 1 at the hard deadline', async () => {
    const { calls, deps } = fakes({ stopUptimeKuma: () => Bun.sleep(40), deadlineMs: 10 })
    await createShutdown(deps)('SIGTERM')
    expect(calls).toContain('exit 1')
    expect(calls.indexOf('exit 1')).toBeLessThan(calls.indexOf('database'))
  })
})

describe('bootOrExit', () => {
  it('logs, flushes and exits 1 when the boot throws', async () => {
    const calls: string[] = []
    const result = await bootOrExit(
      async () => {
        throw new Error('port in use')
      },
      {
        flushTelemetry: () => void calls.push('flush'),
        exit: (code) => void calls.push(`exit ${code}`),
        log: { info: () => {}, warn: () => {}, error: (message) => void calls.push(message) },
      },
    )
    expect(result).toBeUndefined()
    expect(calls).toEqual(['boot failed', 'flush', 'exit 1'])
  })
})

describe('the API entry', () => {
  it('ends with a non-zero exit when a migration fails', async () => {
    // Port 1 refuses the connection, so runMigrations() throws. The OTLP endpoint is a sink that answers 200:
    // an unreachable one makes the exporter retry until the 6 s flush timeout, which would be the whole test.
    const otlp = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('{}') })
    const proc = Bun.spawn(['bun', 'src/index.ts'], {
      cwd: new URL('../..', import.meta.url).pathname,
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
    expect(stderr).toContain('boot failed')
    expect(stdout).not.toContain('api running')
  }, 30_000)
})
