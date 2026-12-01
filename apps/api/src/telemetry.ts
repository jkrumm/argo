import { trace, type Attributes, type Context } from '@opentelemetry/api'
import { logs, SeverityNumber } from '@opentelemetry/api-logs'
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto'
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-proto'
import { resourceFromAttributes } from '@opentelemetry/resources'
import {
  BatchSpanProcessor,
  type ReadableSpan,
  type Span,
  type SpanProcessor,
} from '@opentelemetry/sdk-trace-base'
import { BatchLogRecordProcessor, LoggerProvider } from '@opentelemetry/sdk-logs'
import pkg from '../package.json' with { type: 'json' }
import type { Config } from './env.js'
import { applyResponseStatus } from './lib/server-span-status.js'

// Resource attributes per the ClickStack telemetry contract (vps docs/observability.md §Telemetry contract).
// The release passes the full SHA in OTEL_SERVICE_VERSION; the contract wants the short one.
export function resourceAttributes(input: {
  serviceName: string
  serviceVersion: string
  nodeEnv: 'development' | 'test' | 'production'
  hostName: string
}): Attributes {
  return {
    'service.name': input.serviceName,
    'service.namespace': 'argo',
    'service.version': input.serviceVersion.slice(0, 7),
    'deployment.environment.name': input.nodeEnv === 'production' ? 'prod' : 'dev',
    ...(input.hostName ? { 'host.name': input.hostName } : {}),
  }
}

// D21 — credential-bearing headers must never reach the exporter. Header
// span attributes (`http.request.header.*` / `http.response.header.*`) are
// produced by @elysiajs/opentelemetry, which ships no config to narrow
// header capture (verified against its installed types — the only knob is
// `checkIfShouldTrace`, which decides IF a request is traced, not WHAT gets
// captured). So the defense sits one layer down, at span-processing time,
// where it holds regardless of which instrumentation set the attribute.
const REDACTED_ATTRIBUTE_VALUE = '[redacted]'

// Header names redacted outright, matched case-insensitively. Keep this in
// sync with any new credential-style header the API starts accepting.
export const REDACTED_HEADER_NAMES: ReadonlySet<string> = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'api-key',
])

// Anything else whose header name contains "token" or "secret" is also
// redacted (covers ad hoc headers like `x-refresh-token`, `x-webhook-secret`).
const SENSITIVE_HEADER_NAME_PATTERN = /token|secret/i

const HEADER_ATTRIBUTE_PREFIXES = ['http.request.header.', 'http.response.header.']

// A call made from a document page names it in the referer (the id in the path, the filters in the
// query), whatever route is being traced.
function namesADocument(headerName: string, value: unknown): boolean {
  return headerName === 'referer' && typeof value === 'string' && /\/documents[/?]/.test(value)
}

function isSensitiveHeaderName(headerName: string): boolean {
  const lower = headerName.toLowerCase()
  return REDACTED_HEADER_NAMES.has(lower) || SENSITIVE_HEADER_NAME_PATTERN.test(lower)
}

/**
 * Pure scrubber: given a span (or log record) attributes object, returns an
 * attributes object where every credential-bearing `http.request.header.*`
 * / `http.response.header.*` value is replaced with a fixed redaction
 * marker. The key is kept — losing "this request was authenticated" is a
 * bigger loss to debuggability than the header value is a secret, once the
 * value itself is gone.
 *
 * Case-insensitive on the header-name segment. Non-header attributes
 * (`http.route`, `http.request.method`, `url.*`, `client.address`, …) pass
 * through untouched. Never throws on a non-string attribute value.
 *
 * Returns the same object reference when nothing needed redacting.
 */
export function redactHeaderAttributes(attributes: Attributes): Attributes {
  let redacted: Record<string, Attributes[string]> | undefined

  for (const key of Object.keys(attributes)) {
    const lowerKey = key.toLowerCase()
    const prefix = HEADER_ATTRIBUTE_PREFIXES.find((p) => lowerKey.startsWith(p))
    if (!prefix) continue

    const headerName = lowerKey.slice(prefix.length)
    if (!isSensitiveHeaderName(headerName) && !namesADocument(headerName, attributes[key])) continue

    redacted ??= { ...attributes }
    redacted[key] = REDACTED_ATTRIBUTE_VALUE
  }

  return redacted ?? attributes
}

// The Elysia plugin (@elysiajs/opentelemetry 1.4.x) records every route's request and response body. The API answers calendar,
// mail, chat, GitLab and Jira data, so bodies are dropped on every span; the `*.body.size` attributes stay.
const BODY_ATTRIBUTE_KEYS = ['http.request.body', 'http.response.body'] as const

// A query string can carry a credential (the OAuth callback's `code` and `state`, a `?key=` / `?token=`
// filter). The Elysia plugin records it as `url.query` and again inside `url.full`, `tracedFetch` puts the
// outbound one in `url.full`, and the two URL-valued headers repeat it.
const URL_ATTRIBUTE_KEYS = [
  'url.full',
  'http.request.header.referer',
  'http.response.header.location',
] as const

/**
 * Wraps another SpanProcessor and scrubs credential-bearing header
 * attributes, request/response bodies and query strings off every span in `onEnd`, before it reaches the wrapped
 * processor (and therefore the exporter). Sits at the span-processing
 * layer so it holds no matter which instrumentation set the attribute —
 * see the D21 comment above `redactHeaderAttributes`.
 */
export class ScrubbingSpanProcessor implements SpanProcessor {
  constructor(private readonly next: SpanProcessor) {}

  onStart(span: Span, parentContext: Context): void {
    this.next.onStart(span, parentContext)
  }

  onEnd(span: ReadableSpan): void {
    applyResponseStatus(span)
    const redacted = redactHeaderAttributes(span.attributes)
    if (redacted !== span.attributes) {
      for (const [key, value] of Object.entries(redacted)) {
        span.attributes[key] = value
      }
    }
    for (const key of BODY_ATTRIBUTE_KEYS) delete span.attributes[key]
    delete span.attributes['url.query']
    for (const key of URL_ATTRIBUTE_KEYS) {
      const value = span.attributes[key]
      if (typeof value === 'string') span.attributes[key] = value.replace(/[?#].*$/s, '')
    }
    this.next.onEnd(span)
  }

  forceFlush(): Promise<void> {
    return this.next.forceFlush()
  }

  shutdown(): Promise<void> {
    return this.next.shutdown()
  }
}

/**
 * Builds the trace and log pipelines and registers the log provider; call once, before anything logs or
 * composes. `traces` goes to the Elysia OpenTelemetry plugin through `deps.telemetry`.
 */
export function startTelemetry(config: Config) {
  const base = config.OTEL_EXPORTER_OTLP_ENDPOINT
  const resource = resourceFromAttributes(
    resourceAttributes({
      serviceName: config.OTEL_SERVICE_NAME,
      serviceVersion: config.OTEL_SERVICE_VERSION || pkg.version,
      nodeEnv: config.NODE_ENV,
      hostName: config.OTEL_HOST_NAME,
    }),
  )
  const spanProcessor = new ScrubbingSpanProcessor(
    new BatchSpanProcessor(new OTLPTraceExporter({ url: `${base}/v1/traces` })),
  )
  // Logs — separate LoggerProvider registered globally so `logs.getLogger()` works.
  // Not piped through the elysia plugin's NodeSDK because the sdk-logs version
  // shipped transitively by NodeSDK drifts from ours and TS rejects the union.
  const loggerProvider = new LoggerProvider({
    resource,
    processors: [
      new BatchLogRecordProcessor({ exporter: new OTLPLogExporter({ url: `${base}/v1/logs` }) }),
    ],
  })
  logs.setGlobalLoggerProvider(loggerProvider)

  return {
    // Traces — passed to the @elysiajs/opentelemetry plugin (NodeSDK under the hood).
    traces: {
      serviceName: config.OTEL_SERVICE_NAME,
      resource,
      spanProcessors: [spanProcessor],
    },
    /** Sends the open span and log batches and ends both pipelines; for the way out of the process only. */
    async flush(): Promise<void> {
      const results = await Promise.allSettled([
        spanProcessor.shutdown(),
        loggerProvider.shutdown(),
      ])
      for (const result of results) {
        // Console only: the log pipeline is what is closing.
        // eslint-disable-next-line no-console
        if (result.status === 'rejected')
          // oxlint-disable-next-line eslint/no-console -- the telemetry sink failed; stderr is the last channel
          console.warn('telemetry flush failed', String(result.reason))
      }
    },
  }
}

export type TelemetryConfig = ReturnType<typeof startTelemetry>['traces']

// The instrumentation scope, not the service: `service.name` is the resource's, from `config.OTEL_SERVICE_NAME`.
const SCOPE = 'argo-api'

export const tracer = trace.getTracer(SCOPE, pkg.version)

// Looked up per record: the provider is registered by startTelemetry, after this module loads.
const logger = () => logs.getLogger(SCOPE, pkg.version)

type LogLevel = 'debug' | 'info' | 'warn' | 'error'

const severityMap: Record<LogLevel, { number: SeverityNumber; text: string }> = {
  debug: { number: SeverityNumber.DEBUG, text: 'DEBUG' },
  info: { number: SeverityNumber.INFO, text: 'INFO' },
  warn: { number: SeverityNumber.WARN, text: 'WARN' },
  error: { number: SeverityNumber.ERROR, text: 'ERROR' },
}

function emit(level: LogLevel, body: string, attributes?: Attributes): void {
  const { number, text } = severityMap[level]
  logger().emit(
    attributes
      ? { severityNumber: number, severityText: text, body, attributes }
      : { severityNumber: number, severityText: text, body },
  )
}

/**
 * Structured logger that emits OTel log records (correlated with the active
 * trace via SDK context) AND writes to console for terminal visibility.
 * Prefer this over bare `console.*` in new code so logs show up in HyperDX.
 */
export const log = {
  debug(message: string, attributes?: Attributes): void {
    // eslint-disable-next-line no-console
    console.debug(message, attributes ?? '')
    emit('debug', message, attributes)
  },
  info(message: string, attributes?: Attributes): void {
    // eslint-disable-next-line no-console
    console.info(message, attributes ?? '')
    emit('info', message, attributes)
  },
  warn(message: string, attributes?: Attributes): void {
    // eslint-disable-next-line no-console
    console.warn(message, attributes ?? '')
    emit('warn', message, attributes)
  },
  error(message: string, err?: unknown, attributes?: Attributes): void {
    const errAttrs: Attributes =
      err instanceof Error
        ? {
            'exception.type': err.name,
            'exception.message': err.message,
            'exception.stacktrace': err.stack ?? '',
          }
        : err !== undefined
          ? { 'exception.message': String(err as unknown) }
          : {}
    // eslint-disable-next-line no-console
    console.error(message, err ?? '', attributes ?? '')
    emit('error', message, { ...errAttrs, ...attributes })
  },
}
