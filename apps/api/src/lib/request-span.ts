import {
  context,
  propagation,
  SpanKind,
  SpanStatusCode,
  trace,
  type Span,
} from 'basalt-server/telemetry'
import { Elysia } from 'elysia'
import { tracer } from '../telemetry.js'

// Temporary, until row be-argo-e2: `requestSpan` of `basalt-server/elysia` does this job on Elysia 2 and cannot be
// imported on Elysia 1 (its types fail the typecheck and it needs `@elysia/openapi`; signal filed to basalt-server).
// Same contract: one SERVER span per request, named `{METHOD} {route template}`, with the method, the route and the
// status code and nothing a client sent: no header, body, cookie, query string or path value. It replaces
// `@elysiajs/opentelemetry`, which records all of those and, on a provider that `startTelemetry` registered, has no
// span processor to scrub them.

const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])

const headerGetter = {
  get: (headers: Headers, key: string) => headers.get(key) ?? undefined,
  keys: (headers: Headers) => [...headers.keys()],
}

export type RequestSpanOptions = {
  /** False: the request gets no span. */
  readonly shouldTrace: (request: Request) => boolean
}

export function requestSpan({ shouldTrace }: RequestSpanOptions) {
  const open = new WeakMap<Request, { span: Span; method: string }>()

  return (
    new Elysia({ name: 'argo-request-span' })
      .wrap((fn, request) => {
        if (!shouldTrace(request)) return fn
        const method = METHODS.has(request.method) ? request.method : '_OTHER'
        // An inbound traceparent continues its trace.
        const parent = propagation.extract(context.active(), request.headers, headerGetter)
        const span = tracer.startSpan(
          method === '_OTHER' ? 'HTTP' : method,
          { kind: SpanKind.SERVER, attributes: { 'http.request.method': method } },
          parent,
        )
        open.set(request, { span, method })
        const active = trace.setSpan(parent, span)

        const answer = (response: unknown) => {
          if (response instanceof Response) {
            span.setAttribute('http.response.status_code', response.status)
            if (response.status >= 500) span.setStatus({ code: SpanStatusCode.ERROR })
          }
          span.end()
          return response
        }
        const refuse = (error: unknown): never => {
          span.setStatus({ code: SpanStatusCode.ERROR })
          span.end()
          throw error
        }
        return (...args: unknown[]) => {
          try {
            const result: unknown = context.with(active, () => fn(...args))
            return result instanceof Promise ? result.then(answer, refuse) : answer(result)
          } catch (error) {
            return refuse(error)
          }
        }
      })
      // The route template is only known after routing.
      .onTransform({ as: 'global' }, ({ request, route }) => {
        const entry = open.get(request)
        if (!entry || !route) return
        entry.span.updateName(`${entry.method} ${route}`)
        entry.span.setAttribute('http.route', route)
      })
  )
}
