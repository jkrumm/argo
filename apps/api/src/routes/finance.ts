import { Elysia } from 'elysia'
import type { AppDeps } from '../ports/deps.js'

/**
 * `/finance/*` — a transparent relay to `fin serve` through the `FinanceService` port (the adapter is
 * clients/finance-service.ts). The route parses (the body cap, the path allow-list) and calls; the
 * service's status and JSON body pass through unchanged.
 *
 * KEY HYGIENE. `POST /finance/unlock` carries the 64-hex vault key. The body is read as raw text and
 * forwarded verbatim; it is never parsed or validated (a failed validation echoes the offending value).
 * The typed writes (`POST /finance/api/…`, `WRITE_PATHS`) follow the same rule. What reaches logs and
 * spans is the adapter's to keep clean.
 */

/** A vault key is 64 hex characters; anything near this size is not one. */
const MAX_UNLOCK_BODY_BYTES = 4096
/** The service's own cap on a typed write (`docs/service.md` §Typed writes). */
const MAX_WRITE_BODY_BYTES = 16 * 1024
/** The service's cap on a chart drawing document (`docs/service.md`: 256 KB). */
const MAX_DRAWINGS_BODY_BYTES = 256 * 1024

/** `POST /api/chart/drawings/<ISIN, coin symbol or series id>`: the one write with the larger cap. */
const DRAWINGS_PATH = /^\/api\/chart\/drawings\/[A-Za-z0-9-]{1,64}$/

/**
 * The typed writes of `fin serve` and nothing else: a category or a tax tag for one booking, a
 * recurring override, a merchant rule, a hand-kept depot order (add, close), a chart's drawing
 * document, and the watchlist writes of the market store (a list: create, rename, move, delete; an
 * entry: add, rename, move, remove; the index an ETF tracks). An id is a hex hash or a prefix of one,
 * an order or list id digits, an ISIN, coin symbol or series id letters, digits and hyphens; no other
 * segment shape reaches the service.
 */
const WRITE_PATHS: readonly RegExp[] = [
  /^\/api\/transactions\/[A-Za-z0-9_-]{1,80}\/(?:category|tag)$/,
  /^\/api\/recurring\/overrides$/,
  /^\/api\/merchant-rules$/,
  DRAWINGS_PATH,
  /^\/api\/depot\/orders$/,
  /^\/api\/depot\/orders\/\d{1,12}\/close$/,
  /^\/api\/market\/lists$/,
  /^\/api\/market\/lists\/\d{1,9}(?:\/delete)?$/,
  /^\/api\/market\/lists\/\d{1,9}\/entries$/,
  /^\/api\/market\/lists\/\d{1,9}\/entries\/[A-Za-z0-9-]{1,60}(?:\/delete)?$/,
  /^\/api\/market\/instruments\/[A-Za-z0-9-]{1,20}$/,
]

const tooLarge = (): Response =>
  new Response(JSON.stringify({ error: 'request too large' }), {
    status: 413,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })

const invalidPath = (): Response =>
  new Response(JSON.stringify({ error: 'invalid path' }), {
    status: 400,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })

/** The request body as text, or `null` when it is over `max` bytes (declared or measured). */
async function readCapped(request: Request, max: number): Promise<string | null> {
  const declared = Number(request.headers.get('content-length') ?? 0)
  if (declared > max) return null
  const text = await request.text()
  return new TextEncoder().encode(text).byteLength > max ? null : text
}

/** True for a path that could be decoded again further down: `%` or a dot segment. */
const isUnsafeRest = (rest: string): boolean =>
  rest.includes('%') || rest.split('/').some((segment) => segment === '..' || segment === '.')

export function createFinanceRoutes({ finance }: Pick<AppDeps, 'finance'>) {
  const security = [{ BearerAuth: [] }]
  const lockedNote =
    'Answers 423 `{ "error": "locked" }` while the vault is locked — unlocking is a human-only step (see POST /finance/unlock); do not retry, tell the user.'
  const unavailableResponse = {
    description:
      '`{ "error": "finance service unavailable" }` — `fin serve` is down or unreachable.',
  }

  return new Elysia({ prefix: '/finance' })
    .get('/status', () => finance.status(), {
      detail: {
        tags: ['Finance'],
        summary: 'Finance vault state',
        description:
          'The finance vault lives encrypted on the mini and is opened only by a human with the vault key. Locked: `{ locked: true, unlock_blocked_until }` (`unlock_blocked_until` is an ISO timestamp after repeated wrong keys, else null). Unlocked: `{ locked: false, unlocked_at, idle_lock_at, syncing, last_sync }`, where `last_sync` is `{ started_at, finished_at, ok, error, accounts }` of the latest bank sync or null. Always answers 200 when the service is up, so call this before any /finance/api/* read. The vault locks itself after 30 minutes without an API request. Relayed unchanged from `fin serve`.',
        security,
        responses: {
          200: { description: 'Locked or unlocked state object.' },
          503: unavailableResponse,
        },
      },
    })
    .post(
      '/unlock',
      async ({ request }) => {
        const text = await readCapped(request, MAX_UNLOCK_BODY_BYTES)
        if (text === null) return tooLarge()
        return finance.unlock(text)
      },
      {
        // Raw passthrough: no parser, no body schema. A schema would echo the key in a 422.
        parse: 'none',
        detail: {
          tags: ['Finance'],
          summary: 'Unlock the finance vault (HUMAN-ONLY)',
          description:
            'HUMAN-ONLY — agents must never call this endpoint and never handle, request, store or guess the vault key. The user types or autofills the key in the Argo dashboard (1Password), which posts `{ "key": "<64 hex>" }` here. 204 unlocked (also when already unlocked). 401 `{ "error": "wrong key" }`. 429 after 5 wrong keys: unlock is refused for 15 minutes (see `unlock_blocked_until` in GET /finance/status). The key is relayed verbatim to the loopback service and is never logged or attached to telemetry.',
          security,
          responses: {
            204: { description: 'Unlocked.' },
            401: { description: '`{ "error": "wrong key" }`.' },
            413: { description: 'Body too large to be a key.' },
            429: { description: 'Too many wrong keys; retry after `unlock_blocked_until`.' },
            503: unavailableResponse,
          },
        },
      },
    )
    .post('/lock', () => finance.lock(), {
      parse: 'none',
      detail: {
        tags: ['Finance'],
        summary: 'Lock the finance vault',
        description:
          'Closes the vault and drops the key from the service immediately. 204 whether or not it was unlocked. Safe and idempotent; use it when finance work is finished. Unlocking again needs a human.',
        security,
        responses: { 204: { description: 'Locked.' }, 503: unavailableResponse },
      },
    })
    .post('/sync', () => finance.sync(), {
      parse: 'none',
      detail: {
        tags: ['Finance'],
        summary: 'Start a bank sync',
        description: `Starts a background bank sync (FinTS pull, reconcile, backup) and returns at once with 202. 409 while a run is already active. ${lockedNote} Poll GET /finance/status (\`syncing\`, \`last_sync\`) or GET /finance/sync-runs for the outcome. The service also syncs on unlock when stale, and every 4 hours while unlocked.`,
        security,
        responses: {
          202: { description: 'Sync started.' },
          409: { description: 'A sync is already running.' },
          423: { description: 'Vault locked.' },
          503: unavailableResponse,
        },
      },
    })
    .get('/sync-runs', ({ request }) => finance.syncRuns(new URL(request.url).search), {
      detail: {
        tags: ['Finance'],
        summary: 'Recent bank sync runs',
        description: `The latest sync runs, newest first: started, finished, ok, error and a per-account summary. \`?limit\` caps the rows. ${lockedNote}`,
        security,
        responses: {
          200: { description: 'Array of sync run rows.' },
          423: { description: 'Vault locked.' },
          503: unavailableResponse,
        },
      },
    })
    .get('/api/market/stream', ({ request }) => finance.stream(request), {
      detail: {
        tags: ['Finance'],
        summary: 'Live ING Direkthandel quotes (server-sent events)',
        description:
          '`?symbols=a,b&mic=XETR` (1 to 50, as `market/quote`). A `text/event-stream` that stays open until the client closes it, relayed from `fin serve`: event `state` `{ symbol, live, reason }` for each symbol at once and on every change, event `quote` `{ symbol, currency: "EUR", bid, ask, spread, spread_bps, last, valuation, quoted_at, delay_seconds, source, venue }`, about once a second at most, a comment line every 15 s. While a symbol is `live: false` (07:30 to 22:00 German time only, euro lines of ISINs only) poll `market/quote`; `prev_close`, `change` and `today` come only from that route. Public market data: answers while the vault is locked. Do not call it for a single price, use `market/quote`.',
        security,
        responses: {
          200: { description: 'The event stream.' },
          400: { description: '`{ error }` for a bad symbol list.' },
          503: unavailableResponse,
        },
      },
    })
    .get(
      '/api/*',
      ({ request, params }) => {
        const rest = params['*'] ?? ''
        // No view path contains `%`: encoded dots or slashes could be decoded again further down.
        if (isUnsafeRest(rest)) return invalidPath()
        return finance.read(rest, new URL(request.url).search)
      },
      {
        detail: {
          tags: ['Finance'],
          summary: 'Finance dashboard data (read-only)',
          description: `Read-only views over the finance vault, relayed to \`fin serve\` with the query string unchanged. Amounts are integer cents, months \`YYYY-MM\`, income positive, spending negative. Paths: \`/finance/api/meta\` (first/last budget month, accounts, categories — start here), \`overview?from&to\`, \`month-status?month\`, \`categories?from&to\`, \`merchants?from&to&category\`, \`recurring?all=1\`, \`recurring/overrides\`, \`net-worth\`, \`holdings\`, \`transactions?from&to&account&category&tag&merchant&search&min&max&uncategorized&untagged&sort&dir&offset&limit\` (answers \`{ rows, total }\`), \`tax-year?year\`, and the depot chart: \`market/watchlist\`, \`market/lists\`, \`market/lists/{id}/board\`, \`market/backfill?symbol\`, \`market/search?q\`, \`market/candles?isin&interval=1d|1w|1mo&from&to&limit&splice=index&mic&today=1\` (\`today=1\` appends the running day as a provisional bar), \`market/quote?symbols&mic=XETR\` (live price, bid, ask and session of up to 50 symbols) and \`market/series\` (public market store, they answer while the vault is locked), \`depot/positions\`, \`depot/stats?isin\`, \`depot/trades?isin\` (each with \`plan\` and \`plan_id\`), \`depot/plans?isin\` (ING savings plans with their history and expected against executed months; \`depot/positions\` marks \`running_out\`), \`depot/orders?status&isin\`, \`chart/drawings/{isin}\`. ${lockedNote}`,
          security,
          responses: {
            200: { description: 'JSON view rows.' },
            423: { description: 'Vault locked.' },
            503: unavailableResponse,
          },
        },
      },
    )
    .post(
      '/api/*',
      async ({ request, params }) => {
        const rest = `/api/${params['*'] ?? ''}`
        // Exact allow-list: a POST to any other view path never reaches the service.
        if (isUnsafeRest(rest) || !WRITE_PATHS.some((pattern) => pattern.test(rest))) {
          return invalidPath()
        }
        const cap = DRAWINGS_PATH.test(rest) ? MAX_DRAWINGS_BODY_BYTES : MAX_WRITE_BODY_BYTES
        const text = await readCapped(request, cap)
        if (text === null) return tooLarge()
        return finance.write(rest, text)
      },
      {
        // Raw passthrough, like unlock: no schema (the service validates and owns the 400s), and the
        // body (a merchant, a note) is never parsed, logged or traced here.
        parse: 'none',
        detail: {
          tags: ['Finance'],
          summary: 'Finance vault edits (typed writes)',
          description: `Exactly these writes, relayed to \`fin serve\` with the JSON body verbatim (max 16 KB, 256 KB for a drawing document, else 413; any other POST path is 400): \`/finance/api/transactions/{id}/category\` \`{ category }\` sets a booking's category by hand and returns the booking row; \`/finance/api/transactions/{id}/tag\` \`{ tag | null, note? }\` sets or clears its tax tag; \`/finance/api/recurring/overrides\` \`{ merchant, mode | null, cadence?, note? }\` includes or excludes a merchant in the recurring list; \`/finance/api/merchant-rules\` \`{ pattern, merchant?, category? }\` stores a merchant rule and re-applies categories; \`/finance/api/depot/orders\` \`{ isin, side, type, quantity, limit_price?, stop_price?, valid_until?, account_id?, note? }\` adds a hand-kept order and returns it; \`/finance/api/depot/orders/{id}/close\` \`{ as, note? }\` closes one as executed, cancelled or expired; \`/finance/api/chart/drawings/{isin}\` any JSON object or array stores the chart drawing document of one instrument (an ISIN, coin symbol or series id); the watchlist writes of the public market store (no vault, they answer while it is locked): \`/finance/api/market/lists\` \`{ name }\` creates a list, \`/finance/api/market/lists/{id}\` \`{ name?, position? }\` renames or moves it, \`…/lists/{id}/delete\` deletes it (not the default one), \`…/lists/{id}/entries\` \`{ symbol, display_name? }\` adds an entry (an ISIN, a coin symbol or a series id), \`…/lists/{id}/entries/{symbol}\` \`{ display_name?, position? }\` renames or moves it, \`…/entries/{symbol}/delete\` removes it, \`/finance/api/market/instruments/{isin}\` \`{ index }\` sets the series id an ETF tracks. Removing an entry never deletes prices or trades. Nothing here reaches the bank. The service answers 400 with \`{ error }\` for bad input and 404 for an unknown booking. These change the user's books: do not call them unprompted. ${lockedNote}`,
          security,
          responses: {
            200: { description: 'The updated row, override or `{ pattern, changed }`.' },
            400: { description: 'Not an allowed write path, or the service refused the input.' },
            404: { description: 'Unknown booking.' },
            413: { description: 'Body over 16 KB (256 KB for a drawing document).' },
            423: { description: 'Vault locked.' },
            503: unavailableResponse,
          },
        },
      },
    )
}
