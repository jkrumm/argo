import { SpanStatusCode, trace, type Span } from '@opentelemetry/api'
import type { ReadableSpan } from '@opentelemetry/sdk-trace-base'
import { ElysiaCustomStatusResponse, StatusMap, type Elysia } from 'elysia'

// @elysiajs/opentelemetry 1.4.x sets the server span to Ok when the handler stops, and the SDK treats Ok as
// final, so a later setStatus(ERROR) does nothing. Its `http.response.status_code` is also wrong for a
// returned `Response` (200) and a thrown `status()` (500). So the real status is noted on the span while it
// is open, and `applyResponseStatus` rewrites the ended span before it is exported.
const NOTED_STATUS_ATTRIBUTE = 'argo.response.status_code'
const SENT_STATUS_ATTRIBUTE = 'http.response.status_code'

const serverSpans = new WeakMap<Request, Span>()

function note(span: Span | undefined, status: number): void {
  if (span?.isRecording()) span.setAttribute(NOTED_STATUS_ATTRIBUTE, status)
}

/**
 * Elysia `.wrap()` hook. It must be registered before the opentelemetry plugin: that makes it run inside the
 * plugin's wrapper, where the active span is the server span, and it sees the Response that is sent. A thrown
 * error ends the span before that, which `noteErrorStatus` covers.
 */
export const captureResponseStatus: Parameters<Elysia['wrap']>[0] = (fetch) =>
  function (this: unknown, ...args: unknown[]) {
    const span = trace.getActiveSpan()
    const request = args[0] as Request
    if (span) serverSpans.set(request, span)
    const sent = (response: unknown) => {
      if (response instanceof Response) note(span, response.status)
      return response
    }
    const result: unknown = fetch.apply(this, args as never)
    return result instanceof Promise ? result.then(sent) : sent(result)
  } as typeof fetch

/** For `onError`: the status the error is answered with, noted while the server span is still open. */
export function noteErrorStatus(
  request: Request,
  error: unknown,
  setStatus: number | keyof typeof StatusMap | undefined,
): void {
  const status =
    error instanceof ElysiaCustomStatusResponse
      ? Number(error.code)
      : typeof setStatus === 'string'
        ? StatusMap[setStatus]
        : (setStatus ?? 500)
  note(serverSpans.get(request), status)
}

/** Status Error from 500 up; below that never Error. Mutates the ended span, ahead of the exporter. */
export function applyResponseStatus(span: ReadableSpan): void {
  const status = span.attributes[NOTED_STATUS_ATTRIBUTE]
  if (typeof status !== 'number') return
  delete span.attributes[NOTED_STATUS_ATTRIBUTE]
  span.attributes[SENT_STATUS_ATTRIBUTE] = status
  if (status >= 500) span.status.code = SpanStatusCode.ERROR
  else if (span.status.code === SpanStatusCode.ERROR) {
    span.status.code = SpanStatusCode.UNSET
    delete span.status.message
  }
}
