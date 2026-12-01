import { resolveRange, type UsageRange } from '../lib/usage-query.js'
import type { Clock, Logger } from '../ports/deps.js'
import type { GatewayPickRow, UsageSource } from '../ports/usage.js'

// The Router column of the usage page (spec docs/design/usage-tracking.md v7, R1–R3): where the inference
// gateway sent each request and why (`usage.gateway_picks`), what reached the IU key and for what cause
// (the gateway's `billing = api_key` rows), and whether the prompt cache works per caller and target.
// `gateway_picks` belongs to usage-tracker and may not exist (or be readable) yet: its read is guarded and
// degrades to empty, never a 404 or 500. The SQL is in adapters/usage-source.ts.

type Ports = { source: UsageSource; clock: Clock; log: Logger }

export const IU_CAUSES = [
  'design',
  'eval',
  'claude-code',
  'forced',
  'credit-fallback',
  'route-fallback',
] as const
export type IuCause = (typeof IU_CAUSES)[number]

/**
 * Why a gateway row ended up on the IU key.
 *
 * 1. A row carrying `lane_detail.routeFallback` replaced a refused Claude call: `route-fallback`.
 * 2. A non-Claude model is on IU by design (the seats that were never on credit): `design`, or `eval` when
 *    its purpose is eval. The row has no request path, so "Anthropic" is decided from the model name.
 * 3. A Claude model takes the reason of its pick: `claude-code` and `forced` as they are; `no-pool`,
 *    `drained-retry` and any other reason (a Claude call on IU that nobody forced) are `credit-fallback`.
 *    An `eval-` prefix (`eval-claude-code`, `eval-forced`, `eval-reserve`) reads like its plain reason;
 *    a row without a pick (table missing, row not matched) is `credit-fallback` by elimination.
 */
export function iuCause(input: {
  claude: boolean
  evalPurpose: boolean
  routeFallback: boolean
  reason: string | null
}): IuCause {
  if (input.routeFallback) return 'route-fallback'
  if (!input.claude) return input.evalPurpose ? 'eval' : 'design'
  const reason = (input.reason ?? '').replace(/^eval-/, '')
  if (reason === 'claude-code') return 'claude-code'
  if (reason === 'forced') return 'forced'
  return 'credit-fallback'
}

const codeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** `/usage/router` over the rolling window of `range` as of the clock's now. */
export async function loadRouter({ source, clock, log }: Ports, { range }: { range: UsageRange }) {
  const window = resolveRange(range, clock())
  const picksReadable = await source.tableReadable('gateway_picks')
  if (!picksReadable) {
    log.warn(
      'usage router: usage.gateway_picks missing or unreadable; picks are empty and IU causes unverified',
    )
  }

  const [pickRows, iuRows, cacheRows, routeFallbackMeasured, lastRequestAt] = await Promise.all([
    picksReadable ? source.gatewayPicks(window) : Promise.resolve<GatewayPickRow[]>([]),
    source.gatewayIuRows({ ...window, picksReadable }),
    source.gatewayCache(window),
    source.gatewayRouteFallbackMeasured(),
    source.gatewayLastRequest(),
  ])

  const picks = pickRows
    .map((r) => ({ day: r.day, target: r.picked, reason: r.reason, n: r.count }))
    .toSorted(
      (a, b) =>
        codeUnit(a.day, b.day) || codeUnit(a.target, b.target) || codeUnit(a.reason, b.reason),
    )

  const iuByKey = new Map<string, { day: string; cause: IuCause; usd: number; requests: number }>()
  for (const r of iuRows) {
    const cause = iuCause({
      claude: r.claude,
      evalPurpose: r.evalPurpose,
      routeFallback: r.routeFallback,
      reason: r.reason,
    })
    const key = `${r.day}\u0000${cause}`
    const cell = iuByKey.get(key) ?? { day: r.day, cause, usd: 0, requests: 0 }
    cell.usd += r.usd
    cell.requests += r.requests
    iuByKey.set(key, cell)
  }
  const iu = [...iuByKey.values()].toSorted(
    (a, b) => codeUnit(a.day, b.day) || IU_CAUSES.indexOf(a.cause) - IU_CAUSES.indexOf(b.cause),
  )

  const cache = cacheRows
    .map((r) => {
      const total = r.input + r.cacheRead + r.cacheWrite
      return {
        caller: r.caller,
        target: r.target,
        requests: r.requests,
        hitRate: total > 0 ? r.cacheRead / total : null,
      }
    })
    .toSorted(
      (a, b) =>
        b.requests - a.requests || codeUnit(a.caller, b.caller) || codeUnit(a.target, b.target),
    )

  return {
    picks,
    iu,
    cache,
    picksAvailable: picksReadable,
    routeFallbackMeasured,
    lastRequestAt,
  }
}
