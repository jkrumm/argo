import { resolveRange, type UsageRange } from '../lib/usage-query.js'
import type { Clock } from '../ports/deps.js'
import type { FlowRow, UsageFilters, UsageSource } from '../ports/usage.js'

// Aggregates the usage page reads instead of pulling rows: `flow` (tool · model split of cost and the four
// token classes). The SQL is in adapters/usage-source.ts.

const FOLD_LABEL = 'other'

type Ports = { source: UsageSource; clock: Clock }

/** What the lens ranks by: dollars, or every token class (the volume view, cache-read included). */
const lensValue = (r: FlowRow, lens: 'cost' | 'tokens') =>
  lens === 'cost' ? r.cost : r.input + r.output + r.cacheRead + r.cacheWrite + r.reasoning

/** Largest `top` rows by the lens, the tail summed into one `other` row so totals stay whole. */
function foldFlow(rows: FlowRow[], lens: 'cost' | 'tokens', top: number): FlowRow[] {
  const sorted = rows.toSorted((a, b) => lensValue(b, lens) - lensValue(a, lens))
  if (sorted.length <= top) return sorted
  const tail = sorted.slice(top - 1)
  const other: FlowRow = {
    source: FOLD_LABEL,
    subTool: FOLD_LABEL,
    model: FOLD_LABEL,
    cost: 0,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    calls: 0,
  }
  for (const r of tail) {
    other.cost += r.cost
    other.input += r.input
    other.output += r.output
    other.cacheRead += r.cacheRead
    other.cacheWrite += r.cacheWrite
    other.reasoning += r.reasoning
    other.calls += r.calls
  }
  return [...sorted.slice(0, top - 1), other]
}

/** `/usage/flow` over the rolling window of `range`: the total of the lens and the rows folded to `top`. */
export async function loadFlow(
  { source, clock }: Ports,
  query: { range: UsageRange; lens: 'cost' | 'tokens'; top: number; filters: UsageFilters },
) {
  const window = resolveRange(query.range, clock())
  const rows = await source.flowRows({ ...window, filters: query.filters })
  const total = rows.reduce((sum, r) => sum + lensValue(r, query.lens), 0)
  return { total, rows: foldFlow(rows, query.lens, query.top) }
}
