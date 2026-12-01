import type { FinanceService } from '../ports/relays.js'
import type { Logger } from '../ports/deps.js'
import { tracedFetch } from '../lib/traced-fetch.js'

/**
 * The adapter of `fin serve`, the loopback service in front of the encrypted finance vault (repo
 * ~/SourceRoot/finances, contract docs/service.md). Argo derives nothing: the status of the service
 * (423 locked, 401 wrong key, 429 throttled, 409 sync running) and its JSON body come back as the
 * `Response` the route sends on, so the service stays the single source of truth for the vault's state.
 *
 * KEY HYGIENE. `unlock` carries the 64-hex vault key and a typed write carries a merchant, a note, a
 * rule pattern, an order or a chart drawing: each body is forwarded verbatim and never parsed, logged or
 * attached to a span. Spans carry only the method and the path, with the booking id, order id, ISIN and
 * list symbol masked (`:id`, `:isin`, `:symbol`); the query string is dropped too, because a
 * transaction search term is financial data as well.
 */

const UNAVAILABLE = { error: 'finance service unavailable' } as const
const UPSTREAM_TIMEOUT_MS = 30_000

export type FinanceConfig = {
  /** `http://127.0.0.1:<port>` of `fin serve`. */
  baseUrl: string
  /** `FIN_SERVICE_TOKEN`; empty means the service is not configured here. */
  token: string
}

function isWrongKey(text: string): boolean {
  try {
    return (JSON.parse(text) as { error?: unknown } | null)?.error === 'wrong key'
  } catch {
    return false
  }
}

/**
 * A path as telemetry may see it: the booking id of `/api/transactions/<id>/…`, the id of an order
 * and the ISIN of a chart's drawings are the vault's data (what was edited, what is held), so spans
 * and log lines carry `:id` and `:isin` instead. Also applied to error messages, which a fetch
 * failure may build from the URL.
 */
const telemetryText = (text: string): string =>
  text
    .replace(/\/api\/transactions\/[^/\s?]+/g, '/api/transactions/:id')
    .replace(/\/api\/depot\/orders\/[^/\s?]+/g, '/api/depot/orders/:id')
    .replace(/\/api\/chart\/drawings\/[^/\s?]+/g, '/api/chart/drawings/:isin')
    .replace(/(\/api\/market\/lists\/\d+\/entries)\/[^/\s?]+/g, '$1/:symbol')
    .replace(/\/api\/market\/instruments\/[^/\s?]+/g, '/api/market/instruments/:isin')

/**
 * A failed upstream call as a span may record it: name and message only. Bun's connection errors
 * also carry `path`, the full request URL with its query string (a search term, a merchant) and the
 * booking id of a write.
 */
function recordableError(error: unknown): Error {
  const recorded = new Error(
    telemetryText(error instanceof Error ? error.message : 'finance service call failed'),
  )
  recorded.name = error instanceof Error ? error.name : 'Error'
  return recorded
}

const unavailable = (): Response =>
  new Response(JSON.stringify(UNAVAILABLE), {
    status: 503,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })

/** Status + JSON body of the service, nothing else; the vault data is never cacheable. */
function relay(upstream: Response): Response {
  const headers = new Headers({ 'Cache-Control': 'no-store' })
  const contentType = upstream.headers.get('content-type')
  if (contentType) headers.set('Content-Type', contentType)
  const body = upstream.status === 204 || upstream.status === 205 ? null : upstream.body
  return new Response(body, { status: upstream.status, headers })
}

/**
 * The service's event stream as Argo answers it: cancelling it aborts the upstream request, and an
 * upstream that breaks off ends it, so the client reconnects.
 */
function untilGone(
  body: ReadableStream<Uint8Array>,
  gone: AbortController,
): ReadableStream<Uint8Array> {
  const reader = body.getReader()
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const chunk = await reader.read().catch(() => null)
      if (chunk === null || chunk.done) controller.close()
      else controller.enqueue(chunk.value)
    },
    cancel() {
      gone.abort()
    },
  })
}

export function createFinanceService(config: FinanceConfig & { log: Logger }): FinanceService {
  const { log } = config
  async function forward(
    method: 'GET' | 'POST',
    path: string,
    options: { search?: string; body?: string } = {},
  ): Promise<Response> {
    if (!config.token) {
      log.warn('finance relay: FIN_SERVICE_TOKEN is not set')
      return unavailable()
    }
    const url = `${config.baseUrl}${path}${options.search ?? ''}`
    const loggedPath = telemetryText(path)
    try {
      const upstream = await tracedFetch(
        url,
        {
          method,
          headers: {
            Authorization: `Bearer ${config.token}`,
            ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
          },
          ...(options.body === undefined ? {} : { body: options.body }),
          signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
        },
        {
          sanitizeError: recordableError,
          spanName: `finance ${method} ${path.startsWith('/api/') ? '/api/*' : path}`,
          // Overrides the default `url.full`, which would carry the query string.
          attributes: {
            'url.full': `${config.baseUrl}${loggedPath}`,
            'finance.path': loggedPath,
          },
        },
      )
      // 401 on /unlock means "wrong key" and is the caller's to see. On any other path it can only
      // mean Argo's service token was refused — a deployment fault that must not read as the
      // browser's own session expiring (the dashboard logs out on 401).
      if (upstream.status === 401) {
        // On /unlock the service's own `{ error: "wrong key" }` is the caller's to see; any other 401
        // there is the same refused token and must not read as a wrong key.
        const text = path === '/unlock' ? await upstream.text() : ''
        if (path === '/unlock' && isWrongKey(text)) return relay(new Response(text, upstream))
        log.error('finance relay: service rejected FIN_SERVICE_TOKEN', undefined, {
          path: loggedPath,
        })
        if (path !== '/unlock') await upstream.body?.cancel()
        return unavailable()
      }
      return relay(upstream)
    } catch (error) {
      // Message only (connect refused, timeout): the request body is never part of it.
      log.warn('finance relay: service unreachable', {
        path: loggedPath,
        'error.message': error instanceof Error ? telemetryText(error.message) : 'unknown',
      })
      return unavailable()
    }
  }

  /**
   * `market/stream`, the one long answer: server-sent events that last as long as the client, so no
   * total timeout (only one for the headers). The upstream request ends when Argo's own client goes,
   * whether that shows as the request's abort or as the cancel of the answer's body.
   */
  async function forwardStream(request: Request): Promise<Response> {
    if (!config.token) {
      log.warn('finance relay: FIN_SERVICE_TOKEN is not set')
      return unavailable()
    }
    const path = '/api/market/stream'
    const { search } = new URL(request.url)
    const gone = new AbortController()
    const connecting = setTimeout(() => gone.abort(), UPSTREAM_TIMEOUT_MS)
    try {
      const upstream = await tracedFetch(
        `${config.baseUrl}${path}${search}`,
        {
          headers: { Authorization: `Bearer ${config.token}` },
          signal: AbortSignal.any([request.signal, gone.signal]),
        },
        {
          timeoutMs: 0,
          sanitizeError: recordableError,
          spanName: 'finance GET /api/*',
          attributes: { 'url.full': `${config.baseUrl}${path}`, 'finance.path': path },
        },
      )
      if (upstream.status === 401) {
        log.error('finance relay: service rejected FIN_SERVICE_TOKEN', undefined, { path })
        await upstream.body?.cancel()
        return unavailable()
      }
      // A refusal (a bad symbol's 400) is an ordinary JSON answer.
      if (!upstream.ok || upstream.body === null) return relay(upstream)
      return new Response(untilGone(upstream.body, gone), {
        headers: {
          'Content-Type': upstream.headers.get('content-type') ?? 'text/event-stream',
          'Cache-Control': 'no-store',
        },
      })
    } catch (error) {
      log.warn('finance relay: service unreachable', {
        path,
        'error.message': error instanceof Error ? telemetryText(error.message) : 'unknown',
      })
      return unavailable()
    } finally {
      clearTimeout(connecting)
    }
  }

  return {
    status: () => forward('GET', '/status'),
    unlock: (body) => forward('POST', '/unlock', { body }),
    lock: () => forward('POST', '/lock'),
    sync: () => forward('POST', '/sync'),
    syncRuns: (search) => forward('GET', '/sync-runs', { search }),
    read: (rest, search) => forward('GET', `/api/${rest}`, { search }),
    write: (path, body) => forward('POST', path, { body }),
    stream: forwardStream,
  }
}
