// A tracer double for the tests that assert on a span's attributes, status and events: it replaces `startActiveSpan`
// and `startSpan` on the tracer the code under test holds, so no provider is registered (that is first-come across the test files of one
// bun process). basalt-server's `recordingTelemetry` does this job and is on its master but in no release yet: when one
// ships, this file goes.
import { spyOn } from 'bun:test'
import { SpanStatusCode, type Attributes, type Span, type Tracer } from 'basalt-server/telemetry'

export type RecordedSpan = {
  name: string
  attributes: Record<string, unknown>
  status: { code: SpanStatusCode; message?: string }
  events: Array<{ name: string }>
  ended: number
}

type StartActiveSpan = (...args: unknown[]) => unknown

export function recordSpans(tracer: Tracer) {
  const records: RecordedSpan[] = []
  const byHandle = new WeakMap<object, RecordedSpan>()
  let counter = 0
  let spy: { mockRestore(): void } | undefined
  let startSpy: { mockRestore(): void } | undefined

  function open(name: string, options: { attributes?: Attributes } | undefined): Span {
    const record: RecordedSpan = {
      name,
      attributes: { ...options?.attributes },
      status: { code: SpanStatusCode.UNSET },
      events: [],
      ended: 0,
    }
    counter += 1
    const spanContext = {
      traceId: counter.toString(16).padStart(32, '0'),
      spanId: counter.toString(16).padStart(16, '0'),
      traceFlags: 1,
    }
    const span = {
      spanContext: () => spanContext,
      setAttribute(key: string, value: unknown) {
        record.attributes[key] = value
        return span
      },
      setAttributes(attributes: Record<string, unknown>) {
        Object.assign(record.attributes, attributes)
        return span
      },
      addEvent(eventName: string) {
        record.events.push({ name: eventName })
        return span
      },
      addLink: () => span,
      addLinks: () => span,
      setStatus(status: { code: SpanStatusCode; message?: string }) {
        record.status = status
        return span
      },
      updateName(next: string) {
        record.name = next
        return span
      },
      end() {
        record.ended += 1
      },
      isRecording: () => record.ended === 0,
      recordException() {
        record.events.push({ name: 'exception' })
      },
    }
    records.push(record)
    byHandle.set(span, record)
    return span as unknown as Span
  }

  return {
    /** Replaces the tracer's `startActiveSpan` and `startSpan`: call in `beforeEach`. */
    install() {
      const start: StartActiveSpan = (name, ...rest) => {
        const callback = rest.at(-1) as (span: Span) => unknown
        const options = rest.length > 1 ? (rest[0] as { attributes?: Attributes }) : undefined
        return callback(open(name as string, options))
      }
      spy = spyOn(tracer, 'startActiveSpan').mockImplementation(start as never)
      startSpy = spyOn(tracer, 'startSpan').mockImplementation(((
        name: string,
        options?: { attributes?: Attributes },
      ) => open(name, options)) as never)
    },
    /** Puts the tracer back: call in `afterEach`. */
    restore() {
      spy?.mockRestore()
      startSpy?.mockRestore()
    },
    reset() {
      records.length = 0
    },
    /** The record of a span the double handed out. */
    of(span: Span): RecordedSpan | undefined {
      return byHandle.get(span)
    },
    /** Every span that has ended, in the order they opened. */
    finished(): RecordedSpan[] {
      return records.filter((record) => record.ended > 0)
    },
  }
}
