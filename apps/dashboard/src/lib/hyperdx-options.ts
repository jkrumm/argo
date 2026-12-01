/**
 * The HyperDX browser SDK options that keep the finance vault's plaintext, document ids and mail out
 * of ClickStack (which runs on the VPS; that data stays on the mini). Split out of `hyperdx.ts` so a test can pin
 * them without initialising the SDK.
 */

/** rrweb skips every element with this class: the finance layout root and the mail pages carry it. */
export const HYPERDX_BLOCK_CLASS = 'hdx-block'

/**
 * Requests the SDK must not instrument at all. Finance fetches carry merchants and search terms in
 * their query strings; with no span there is no URL and no `traceparent` header either.
 */
export const HYPERDX_IGNORE_URLS: RegExp[] = [
  /\/@vite\//,
  /\/__vite_ping/,
  /\.hot-update\./,
  /\/node_modules\/.vite\//,
  /\/api\/finance\//,
  // Document requests carry the id (date, issuer, title) in the path.
  /\/api\/paper\//,
  // Mail topics: titles, senders and summaries are in the responses.
  /\/api\/mail\//,
]
