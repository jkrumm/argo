import type { Logger } from '../ports/deps.js'
import type { ModelPick } from '../ports/relays.js'
import { tracedFetch } from '../lib/traced-fetch.js'

/**
 * The adapter of the modelpick server (repo ~/SourceRoot/modelpick), the loopback, read-only service
 * that ranks the IU-reachable models against Artificial Analysis and the agw route table. No service
 * token: the server binds loopback and only reads. Argo derives nothing; the status code and JSON body of
 * the service pass through, and a service that is down answers 503.
 */

const UNAVAILABLE = { error: 'models service unavailable' } as const
const UPSTREAM_TIMEOUT_MS = 30_000

export type ModelPickConfig = {
  /** `http://127.0.0.1:<port>` of the modelpick server. */
  baseUrl: string
  log: Logger
}

const unavailable = (): Response =>
  new Response(JSON.stringify(UNAVAILABLE), {
    status: 503,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })

export function createModelPick({ baseUrl, log }: ModelPickConfig): ModelPick {
  async function forward(path: string): Promise<Response> {
    try {
      const upstream = await tracedFetch(
        `${baseUrl}${path}`,
        { method: 'GET', signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) },
        { spanName: `models GET ${path}` },
      )
      const headers = new Headers({ 'Cache-Control': 'no-store' })
      const contentType = upstream.headers.get('content-type')
      if (contentType) headers.set('Content-Type', contentType)
      return new Response(upstream.body, { status: upstream.status, headers })
    } catch (error) {
      log.warn('models relay: service unreachable', {
        path,
        'error.message': error instanceof Error ? error.message : 'unknown',
      })
      return unavailable()
    }
  }

  return { efficiency: () => forward('/api/efficiency') }
}
