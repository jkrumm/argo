import { logs, SeverityNumber, trace, type Attributes } from 'basalt-server/telemetry'
import pkg from '../package.json' with { type: 'json' }

// The SDK, its exporters and the resource are basalt-server's: index.ts starts them with `startTelemetry`. What is
// left here is what this server records with, which does nothing until that has run.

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
