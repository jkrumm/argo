// fallow-ignore-file unused-file
// Spawned by lib/server-span-status.test.ts: the real app registers a global OpenTelemetry
// provider, which would break other test files sharing the process, so it runs on its own.
import { SpanKind } from '@opentelemetry/api'
import type { ReadableSpan, SpanProcessor } from '@opentelemetry/sdk-trace-base'
import { status } from 'elysia'
import { createApp } from '../app.js'
import { parseEnv } from '../env.js'
import { fakeDeps } from '../ports/fakes.js'
import { startTelemetry } from '../telemetry.js'

const ended: { name: string; code: number; status: unknown }[] = []
// What the exporter would get: read at onEnd, after the scrubbing processor in front of it.
const recorder: SpanProcessor = {
  onStart: () => {},
  onEnd: (span: ReadableSpan) => {
    if (span.kind !== SpanKind.SERVER) return
    ended.push({
      name: span.name,
      code: span.status.code,
      status: span.attributes['http.response.status_code'],
    })
  },
  forceFlush: async () => {},
  shutdown: async () => {},
}
const config = parseEnv(Bun.env)
const telemetry = startTelemetry(config)
telemetry.traces.spanProcessors.push(recorder as never)
const app = createApp(fakeDeps({ config, telemetry: telemetry.traces }))

app
  .get('/probe/ok', () => 'ok')
  .get('/probe/throws', () => {
    throw new Error('boom')
  })
  .get('/probe/returns-500', () => status(500, 'x'))
  .get('/probe/raw-503', () => new Response('x', { status: 503 }))
  .get('/probe/set-502', ({ set }) => {
    set.status = 502
    return 'x'
  })
  .get('/probe/throws-503', async () => {
    await Bun.sleep(1)
    throw status(503, 'x')
  })
  .get('/probe/returns-404', () => status(404, 'x'))
  .get('/probe/raw-404', () => new Response('x', { status: 404 }))
  .get('/probe/throws-404', () => {
    throw status(404, 'x')
  })

const paths = [
  'ok',
  'throws',
  'returns-500',
  'raw-503',
  'set-502',
  'throws-503',
  'returns-404',
  'raw-404',
  'throws-404',
  'unmatched',
]
const results: Record<string, unknown> = {}
for (const path of paths) {
  const before = ended.length
  const res = await app.handle(
    new Request(`http://localhost/probe/${path}`, {
      headers: { Authorization: `Bearer ${config.API_SECRET}` },
    }),
  )
  await Bun.sleep(50)
  const [span, ...extra] = ended.slice(before)
  results[path] = { sent: res.status, code: span?.code, status: span?.status, extra: extra.length }
}
process.stdout.write(`RESULT ${JSON.stringify(results)}\n`)
process.exit(0)
