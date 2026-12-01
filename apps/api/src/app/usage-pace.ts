import { capState } from '../lib/iu-budget.js'
import { DEFAULT_IU_KEY, IU_KEY_LIMIT_USD } from '../lib/iu-keys.js'
import {
  buildPace,
  poolAccounts,
  POOL_REGISTRY,
  RATE_WINDOW_MS,
  rateOf,
  round4,
  selectCycles,
  utcDay,
  type CycleInput,
  type PoolInput,
} from '../lib/usage-pace.js'
import type { Clock, Logger } from '../ports/deps.js'
import type { UsageSource } from '../ports/usage.js'
import { loadIuBudget } from './usage-iu-budget.js'

// GET /usage/pace: will the Claude API credit be spent before it expires? Spec:
// docs/design/usage-tracking.md §Pace model and §Endpoints. The arithmetic is pure (`lib/usage-pace.ts`);
// this reads through the `UsageSource` port. `credit_cycles`, `platform_cost` and `gateway_picks` belong to
// usage-tracker and may not exist (or be readable) yet: each of those reads is guarded (`tableReadable`, a
// try/catch around the report) and degrades to the decided empty shape. The personal key degrades like
// `/usage/iu-budget` does without portal data: zero, state ok, `fetchedAt` null, which is how the page reads
// "no portal report".

type Ports = { source: UsageSource; clock: Clock; log: Logger }

interface CycleRow extends CycleInput {
  account: string
}

/** An instant from SQL's ISO text; null when absent or not a date (never an Invalid Date). */
function parseInstant(value: unknown): Date | null {
  if (value === null || value === undefined) return null
  const date = new Date(String(value as unknown))
  return Number.isNaN(date.getTime()) ? null : date
}

const message = (error: unknown) => (error instanceof Error ? error.message : 'unknown error')

async function readCycles(source: UsageSource): Promise<CycleRow[]> {
  const rows = await source.creditCycles()
  return rows.flatMap((r): CycleRow[] => {
    const start = parseInstant(r.cycleStart)
    if (start === null) return []
    return [
      {
        account: r.account,
        start,
        end: parseInstant(r.cycleEnd),
        grantUsd: r.grantUsd,
        closedAt: parseInstant(r.closedAt),
        reconciledUsd: r.reconciledUsd,
        unspentUsd: r.unspentUsd,
      },
    ]
  })
}

/**
 * The provider's daily figures of one account from `fromDay`. A table of another shape than expected
 * (a column renamed upstream) degrades to "no report" instead of failing the endpoint.
 */
async function readReported({ source, log }: Ports, account: string, fromDay: string) {
  try {
    const { days, refreshedAt } = await source.reportedSpend(account, fromDay)
    return { days, refreshedAt: parseInstant(refreshedAt) }
  } catch (error) {
    log.warn(`pace: usage.platform_cost unreadable for ${account}: ${message(error)}`)
    return null
  }
}

/** `/usage/iu-budget?iuKey=personal`, reduced to what the verdict band needs; the empty shape if unreadable. */
async function readPersonalKey({ source, log }: Ports, now: Date) {
  const capUsd = IU_KEY_LIMIT_USD[DEFAULT_IU_KEY]
  try {
    const budget = await loadIuBudget({ source, clock: () => now }, DEFAULT_IU_KEY)
    return {
      rolling30Usd: budget.rolling30Usd,
      capUsd: budget.limitUsd,
      state: capState(budget.rolling30Usd, budget.limitUsd),
      underCapOn: budget.underCapOn,
      fetchedAt: budget.fetchedAt,
    }
  } catch (error) {
    log.warn(`pace: iu portal unreadable: ${message(error)}`)
    return { rolling30Usd: 0, capUsd, state: 'ok' as const, underCapOn: null, fetchedAt: null }
  }
}

/** `/usage/pace` as of the clock's now. */
export async function loadPace(ports: Ports) {
  const { source } = ports
  const now = ports.clock()
  const [cyclesReadable, platformReadable, picksReadable] = await Promise.all([
    source.tableReadable('credit_cycles'),
    source.tableReadable('platform_cost'),
    source.tableReadable('gateway_picks'),
  ])
  const cycleRows = cyclesReadable ? await readCycles(source) : []

  const [cutoverIso, demand, claudeOnIuUsd, personalKey, pools] = await Promise.all([
    source.gatewayCutover(),
    source.creditDemand({ now, windowMs: RATE_WINDOW_MS, picksReadable }),
    source.claudeOnIuUsd(picksReadable),
    readPersonalKey(ports, now),
    Promise.all(
      poolAccounts(cycleRows.map((c) => c.account)).map(async (account): Promise<PoolInput> => {
        const cycles = cycleRows.filter((c) => c.account === account)
        const current = selectCycles(cycles, now).current
        const registryGrantUsd = POOL_REGISTRY.find((p) => p.account === account)?.grantUsd ?? 0
        const base = {
          account,
          registryGrantUsd,
          cyclesNewestFirst: cycles,
          reported: null,
          reportedAt: null,
        }
        // Not enabled, or ended and awaiting its reconcile: no balance, so nothing to read.
        if (!current || selectCycles(cycles, now).status === 'awaiting-reconcile') {
          return { ...base, metered: [] }
        }
        const [metered, reported] = await Promise.all([
          source.meteredSpend(account, current.start, now),
          platformReadable
            ? readReported(ports, account, utcDay(current.start))
            : Promise.resolve(null),
        ])
        return {
          ...base,
          metered,
          reported: reported?.days ?? null,
          reportedAt: reported?.refreshedAt ?? null,
        }
      }),
    ),
  ])

  const cutover = parseInstant(cutoverIso)
  const rate = rateOf({ now, cutover, ...demand })
  const pace = buildPace({ now, pools, rate })
  return {
    asOf: now.toISOString(),
    cutover: (cutover ?? now).toISOString(),
    ...pace,
    claudeOnIuUsd: round4(claudeOnIuUsd),
    personalKey,
  }
}
