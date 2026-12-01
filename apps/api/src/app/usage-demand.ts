import { DEMAND_PURPOSES, resolveRange, type UsageRange } from '../lib/usage-query.js'
import type { Clock } from '../ports/deps.js'
import type { DemandBy, DemandPurpose, UsageSource } from '../ports/usage.js'

// The Demand column of the usage page (spec docs/design/usage-tracking.md v7, D1–D2): which workflows,
// steps, models, origins, callers and repos draw the gateway's spend, split by purpose and payer.
// The SQL (the twins CTE, the key expressions, the filters) is in adapters/usage-source.ts.

/** Keys that stand for "none": never folded into the tail, so their share stays visible (as in /usage/split). */
const NEVER_FOLDED: ReadonlySet<string> = new Set(['(unset)', '(unknown)', '(unknown model)'])
const FOLD_KEY = '(other)'

type Ports = { source: UsageSource; clock: Clock }

export interface DemandParams {
  range: UsageRange
  by: DemandBy
  top: number
  workflow?: string | undefined
  purpose?: readonly DemandPurpose[] | undefined
  payer?: readonly string[] | undefined
}

const codeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** `/usage/demand` over the rolling window of `range` as of the clock's now. */
export async function loadDemand({ source, clock }: Ports, query: DemandParams) {
  const window = resolveRange(query.range, clock())
  const base = {
    ...window,
    by: query.by,
    workflow: query.workflow,
    purposes: query.purpose,
    payers: query.payer,
  }
  const all = (await source.demandRows(base))
    .map((r) => ({
      key: r.key,
      usd: r.usd,
      freshTokens: r.fresh,
      cacheReadTokens: r.cacheRead,
      requests: r.requests,
      runs: r.runs,
      byPurpose: r.byPurpose,
      byPayer: Object.fromEntries(Object.entries(r.byPayer).filter(([, usd]) => usd !== 0)),
    }))
    .toSorted((a, b) => b.usd - a.usd || codeUnit(a.key, b.key))

  // Past ?top the tail is one `(other)` row (the unset buckets stay); totals are the sum of every row.
  const cut = all.length <= query.top ? all : all.slice(0, query.top - 1)
  const rest = all.length <= query.top ? [] : all.slice(query.top - 1)
  const rows = [...cut, ...rest.filter((r) => NEVER_FOLDED.has(r.key))]
  const tail = rest.filter((r) => !NEVER_FOLDED.has(r.key))
  if (tail.length > 0) {
    // Distinct runs do not add up across keys (a run spans models and steps): count them over the tail's rows.
    const runs = await source.demandRuns({ ...base, keys: tail.map((r) => r.key) })
    const other = {
      key: FOLD_KEY,
      usd: 0,
      freshTokens: 0,
      cacheReadTokens: 0,
      requests: 0,
      runs,
      byPurpose: { prod: 0, eval: 0, verify: 0, other: 0 } as Record<DemandPurpose, number>,
      byPayer: {} as Record<string, number>,
    }
    for (const r of tail) {
      other.usd += r.usd
      other.freshTokens += r.freshTokens
      other.cacheReadTokens += r.cacheReadTokens
      other.requests += r.requests
      for (const p of DEMAND_PURPOSES) {
        other.byPurpose[p] += r.byPurpose[p]
      }
      for (const [payer, usd] of Object.entries(r.byPayer)) {
        other.byPayer[payer] = (other.byPayer[payer] ?? 0) + usd
      }
    }
    rows.push(other)
  }

  return {
    rows,
    totals: {
      usd: all.reduce((acc, r) => acc + r.usd, 0),
      requests: all.reduce((acc, r) => acc + r.requests, 0),
    },
  }
}
