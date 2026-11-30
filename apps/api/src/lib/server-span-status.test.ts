import { beforeAll, describe, expect, it } from 'bun:test'
import { SpanStatusCode } from '@opentelemetry/api'

type Result = { sent: number; code: number; status: number; extra: number }
let results: Record<string, Result> = {}

beforeAll(async () => {
  const proc = Bun.spawn(
    ['bun', new URL('../test/span-status-probe.ts', import.meta.url).pathname],
    {
      env: { ...process.env, OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:1' },
      stdout: 'pipe',
      stderr: 'ignore',
    },
  )
  const out = await new Response(proc.stdout).text()
  await proc.exited
  const line = out.split('\n').find((l) => l.startsWith('RESULT '))
  results = JSON.parse(line?.slice('RESULT '.length) ?? '{}')
}, 30_000)

describe('server span status of the real app', () => {
  it.each([
    ['throws', 500],
    ['returns-500', 500],
    ['raw-503', 503],
    ['set-502', 502],
    ['throws-503', 503],
  ])('%s ends Error with status %i', (path, status) => {
    expect(results[path]).toEqual({ sent: status, code: SpanStatusCode.ERROR, status, extra: 0 })
  })

  it.each([
    ['ok', 200],
    ['returns-404', 404],
    ['raw-404', 404],
    ['throws-404', 404],
    ['unmatched', 404],
  ])('%s does not end Error', (path, status) => {
    expect(results[path]).toMatchObject({ sent: status, status, extra: 0 })
    expect(results[path]?.code).not.toBe(SpanStatusCode.ERROR)
  })
})
