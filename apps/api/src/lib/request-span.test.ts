import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { SpanStatusCode } from 'basalt-server/telemetry'
import { recordingTelemetry } from 'basalt-server/test'
import { Elysia, status } from 'elysia'
import { requestSpan } from './request-span.js'
import { shouldTraceRequest } from './trace-filter.js'

let telemetry: ReturnType<typeof recordingTelemetry>
beforeEach(() => {
  telemetry = recordingTelemetry()
})
afterEach(() => telemetry.stop())

const app = new Elysia()
  .use(requestSpan({ shouldTrace: shouldTraceRequest }))
  .get('/ok', () => 'ok')
  .get('/items/:id', ({ params }) => params.id)
  .get('/boom', () => {
    throw new Error('boom')
  })
  .get('/unavailable', () => status(503, 'down'))
  .get('/missing', () => status(404, 'none'))
  .get('/health', () => 'ok')
  .get('/finance/status', () => 'locked')

async function call(path: string, headers: Record<string, string> = {}) {
  const response = await app.handle(new Request(`http://localhost${path}`, { headers }))
  await response.text()
  return response.status
}

describe('requestSpan', () => {
  it('names the span by method and route template and records the status', async () => {
    expect(await call('/items/secret-id?token=abc')).toBe(200)
    const [span] = telemetry.spans
    expect(span?.name).toBe('GET /items/:id')
    expect(span?.attributes).toEqual({
      'http.request.method': 'GET',
      'http.route': '/items/:id',
      'http.response.status_code': 200,
    })
  })

  it('records nothing a client sent', async () => {
    await call('/ok?token=qzx', { authorization: 'Bearer secret', cookie: 'a=b' })
    // No needle may be spellable in hex: the serialized spans carry random trace and span ids.
    expect(JSON.stringify(telemetry.spans)).not.toMatch(/secret|token|qzx|cookie/)
  })

  it('ends Error from a 500 answer on and never below', async () => {
    expect(await call('/boom')).toBe(500)
    expect(await call('/unavailable')).toBe(503)
    expect(await call('/missing')).toBe(404)
    const codes = telemetry.spans.map((span) => [
      span.attributes['http.response.status_code'],
      span.status.code,
    ])
    expect(codes).toEqual([
      [500, SpanStatusCode.ERROR],
      [503, SpanStatusCode.ERROR],
      [404, SpanStatusCode.UNSET],
    ])
  })

  it('names an unmatched request by its method alone', async () => {
    expect(await call('/nope/123')).toBe(404)
    expect(telemetry.spans[0]?.name).toBe('GET')
  })

  it('opens no span for the probe and the finance relay', async () => {
    await call('/health')
    await call('/finance/status')
    expect(telemetry.spans).toEqual([])
  })
})
