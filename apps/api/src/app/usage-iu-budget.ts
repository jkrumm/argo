import {
  IU_WINDOW_DAYS,
  addDays,
  computeBudget,
  mergeModels,
  reconcileDays,
  underCapOn,
} from '../lib/iu-budget.js'
import { DEFAULT_IU_KEY, IU_KEY_LIMIT_USD, type IuKey } from '../lib/iu-keys.js'
import type { Clock } from '../ports/deps.js'
import type { UsageSource } from '../ports/usage.js'

// IU's own cost report, read from `usage.iu_portal_cost` (written by usage-tracker). The cap,
// can-spend-today and the portal-vs-tracked reconciliation are computed from it, never from our own
// price estimate (`cost_usd` on the usage rows).

type Ports = { source: UsageSource; clock: Clock }

/**
 * The `/usage/iu-budget` body of one key, shared with `/usage/pace` (`personalKey`). `underCapOn` is the
 * first day the rolling window drops under the cap at the last 7 days' mean; null when already under or
 * never within 60 days.
 */
export async function loadIuBudget({ source, clock }: Ports, iuKey: IuKey = DEFAULT_IU_KEY) {
  const limitUsd = IU_KEY_LIMIT_USD[iuKey]
  const latest = await source.latestPortalDay(iuKey)
  if (!latest) {
    return {
      ...computeBudget([], clock().toISOString().slice(0, 10), limitUsd),
      iuKey,
      fetchedAt: null,
      underCapOn: null,
    }
  }
  const cells = await source.portalCells(iuKey, addDays(latest.day, -2 * IU_WINDOW_DAYS))
  return {
    ...computeBudget(cells, latest.day, limitUsd),
    iuKey,
    fetchedAt: new Date(latest.fetchedAt).toISOString(),
    underCapOn: underCapOn({ cells, today: latest.day, capUsd: limitUsd }),
  }
}

export async function loadIuReconcile(
  { source, clock }: Ports,
  { days, iuKey }: { days: number; iuKey: IuKey },
) {
  const latest = await source.latestPortalDay(iuKey)
  const today = latest?.day ?? clock().toISOString().slice(0, 10)
  // Days before the portal's first report have no portal figure to compare against.
  const earliest = latest ? await source.earliestPortalDay(iuKey) : null
  const requested = addDays(today, -(days - 1))
  const from = earliest && earliest > requested ? earliest : requested
  const span = Math.round((Date.parse(today) - Date.parse(from)) / 86_400_000) + 1

  const rows = await source.portalReconcile({ iuKey, from, today })
  const toMap = (list: Array<{ key: string; usd: number }>) =>
    new Map(list.map((r) => [r.key, Number(r.usd)]))
  const portalByDay = toMap(rows.portalDays)
  const trackedByDay = toMap(rows.trackedDays)
  const sumOf = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0)
  const round2 = (n: number) => Math.round(n * 100) / 100

  return {
    iuKey,
    days: latest ? reconcileDays(portalByDay, trackedByDay, today, span) : [],
    models: mergeModels(toMap(rows.portalModels), toMap(rows.trackedModels)),
    unpricedRows: rows.unpricedRows,
    windowTotals: {
      portalUsd: round2(sumOf(portalByDay)),
      trackedUsd: round2(sumOf(trackedByDay)),
    },
  }
}
