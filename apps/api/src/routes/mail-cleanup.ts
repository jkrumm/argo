import { createHash, timingSafeEqual } from 'node:crypto'
import { Elysia } from 'elysia'
import { MailCoreError } from '../clients/mail-core.js'
import type { AppDeps } from '../ports/deps.js'
import { log } from '../telemetry.js'

/**
 * `/mail/cleanup/*` — the owner's door to the mail core's cleanup API (`docs/api/mail.md` §Cleanup). The core
 * executes a batch only for its caller `session`, whose token this process holds. The global bearer is shared with
 * machine callers, so it does not open this door alone: every route also needs the owner key, which only the owner's
 * browser holds. Hidden from OpenAPI: no machine caller is meant to find or use it.
 */

export const OWNER_KEY_HEADER = 'x-argo-owner-key'

const PREFIX = '/mail/cleanup'
const METHODS = new Set(['GET', 'POST', 'PATCH', 'DELETE'])
/** Only what the cleanup routes use: letters, digits, dashes, underscores and the slashes between segments. */
const SAFE_PATH = /^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/

const digest = (value: string) => createHash('sha256').update(value).digest()

const answer = (status: number, body: string, contentType = 'application/json') =>
  new Response(body, {
    status,
    headers: { 'Content-Type': contentType, 'Cache-Control': 'no-store' },
  })

const refuse = (status: number, error: string, detail?: string) =>
  answer(status, JSON.stringify({ error, ...(detail === undefined ? {} : { detail }) }))

/** A change is accepted only from the dashboard itself: `Sec-Fetch-Site`, with `Origin` as the fallback. */
function isSameOrigin(request: Request): boolean {
  const site = request.headers.get('sec-fetch-site')
  if (site !== null) return site === 'same-origin'
  const origin = request.headers.get('origin')
  if (!origin) return false
  try {
    return new URL(origin).host === new URL(request.url).host
  } catch {
    return false
  }
}

const FAILURE_DETAIL: Record<string, string> = {
  'key rejected': 'The mail core refused this server’s session token.',
  unreachable: 'The mail core is not reachable.',
}

export function createMailCleanupRoutes({
  config,
  mailCleanup,
}: Pick<AppDeps, 'config' | 'mailCleanup'>) {
  const ownerDigest = config.MAIL_CLEANUP_OWNER_KEY ? digest(config.MAIL_CLEANUP_OWNER_KEY) : null

  const isOwner = (request: Request): boolean => {
    const key = request.headers.get(OWNER_KEY_HEADER)
    return ownerDigest !== null && key !== null && timingSafeEqual(digest(key), ownerDigest)
  }

  const proxy = async ({ request }: { request: Request }): Promise<Response> => {
    if (!isOwner(request)) return refuse(403, 'owner_key_required')
    if (!mailCleanup.configured) return refuse(503, 'cleanup_unavailable')
    // Elysia also routes HEAD to a GET handler.
    if (!METHODS.has(request.method)) return refuse(405, 'method_not_allowed')
    if (request.method !== 'GET' && !isSameOrigin(request)) return refuse(403, 'cross_origin')

    const url = new URL(request.url)
    const path = url.pathname.slice(PREFIX.length + 1)
    if (!SAFE_PATH.test(path)) return refuse(404, 'not_found')

    const body = request.method === 'GET' || request.method === 'DELETE' ? '' : await request.text()
    try {
      const upstream = await mailCleanup.forward({
        method: request.method,
        path,
        search: url.search,
        body,
      })
      return answer(upstream.status, upstream.body, upstream.contentType)
    } catch (error) {
      if (!(error instanceof MailCoreError)) throw error
      log.warn('mail cleanup: the mail core gave no usable answer', { reason: error.reason })
      // Never the core's own 401/403: the dashboard reads a 401 as its own bearer expiring.
      return refuse(502, 'mail_core_failed', FAILURE_DETAIL[error.reason])
    }
  }

  // `parse: 'none'`: the body goes to the core as sent.
  const options = { parse: 'none', detail: { hide: true } } as const
  return new Elysia({ prefix: PREFIX })
    .get('/*', proxy, options)
    .post('/*', proxy, options)
    .patch('/*', proxy, options)
    .delete('/*', proxy, options)
}
