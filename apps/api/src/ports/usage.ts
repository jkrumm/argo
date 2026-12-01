import type { PortalCell } from '../lib/iu-budget.js'
import type { IuKey } from '../lib/iu-keys.js'
import type { DaySpend } from '../lib/usage-pace.js'

/**
 * The `usage` schema as the routes read it. usage-tracker owns the schema and the role `argo` has SELECT
 * only: every method here is a read with plain arguments, and none takes a statement, so a write cannot
 * be spelled through this port. The adapter (adapters/usage-source.ts) holds the SQL; `fakeUsageSource`
 * (ports/fakes.ts) answers from the rows a test hands it.
 */

/** Tables of usage-tracker that may not exist, or not be readable by the role, yet. */
export type CreditTable = 'credit_cycles' | 'platform_cost' | 'gateway_picks'

// ── Quota and the account picker ──────────────────────────────────────────────────────────────

export interface QuotaPointRow {
  account: string
  epoch: number
  fiveHourPct: number | null
  sevenDayPct: number | null
}

export interface QuotaResetRow {
  account: string
  window: 'five_hour' | 'seven_day'
  epoch: number
}

export interface LatestQuotaRow {
  account: string
  sampledAt: string
  fiveHourPct: number | null
  sevenDayPct: number | null
  sevenDayResetsAt: string | null
  authOk: boolean | null
}

export interface PickCountRow {
  lane: string
  picked: string
  reason: string
  count: number
  staleCount: number
}

export interface PickSeriesRow {
  epoch: number
  key: string
  count: number
}

export interface AccountPickRow {
  ts: string | Date
  lane: string
  picked: string
  reason: string
  stale: boolean
  snapshot: unknown
}

export interface QuotaWindowRow {
  account: string
  window: 'five_hour' | 'seven_day'
  resetAt: string | Date
  pct: number | null
  lastSample: string | Date | null
  firstPick: string | Date | null
}

// ── IU portal ─────────────────────────────────────────────────────────────────────────────────

export interface KeyedUsd {
  key: string
  usd: number
}

export interface PortalReconcileRows {
  portalDays: KeyedUsd[]
  portalModels: KeyedUsd[]
  trackedDays: KeyedUsd[]
  trackedModels: KeyedUsd[]
  unpricedRows: number
}

// ── Credit pace ───────────────────────────────────────────────────────────────────────────────

/** One `usage.credit_cycles` row; the instants are ISO text straight from SQL. */
export interface CreditCycleRow {
  account: string
  cycleStart: string | null
  cycleEnd: string | null
  grantUsd: number
  closedAt: string | null
  reconciledUsd: number | null
  unspentUsd: number | null
}

export type UsageSource = {
  /** Last sample per account and bucket over the window, and the reset instants that fell inside it. */
  quotaSeries(query: {
    fromIso: string
    accounts: string[] | undefined
    bucketMinutes: number
  }): Promise<{ points: QuotaPointRow[]; resets: QuotaResetRow[] }>
  /** The newest sample per account. */
  latestQuota(accounts: string[] | undefined): Promise<LatestQuotaRow[]>
  /** Picker decisions: the lane x picked x reason counts and a series keyed by `picked` or `reason`. */
  pickSummary(query: {
    fromIso: string
    bucketHours: number
    groupBy: 'picked' | 'reason'
  }): Promise<{ counts: PickCountRow[]; series: PickSeriesRow[] }>
  picks(fromIso: string): Promise<AccountPickRow[]>
  /** Quota windows that reset since `fromIso`, with the last sample before the reset and the first pick after it. */
  quotaWindows(fromIso: string): Promise<QuotaWindowRow[]>

  /** Newest portal day of one key with its fetch instant, or null when nothing was synced. */
  latestPortalDay(iuKey: IuKey): Promise<{ day: string; fetchedAt: string } | null>
  earliestPortalDay(iuKey: IuKey): Promise<string | null>
  /** Portal cost per day and label after `afterDay` (exclusive). */
  portalCells(iuKey: IuKey, afterDay: string): Promise<PortalCell[]>
  /** Portal cost and our tracked cost of one key between two UTC days (inclusive), per day and per model. */
  portalReconcile(query: {
    iuKey: IuKey
    from: string
    today: string
  }): Promise<PortalReconcileRows>

  tableReadable(table: CreditTable): Promise<boolean>
  creditCycles(): Promise<CreditCycleRow[]>
  /** The gateway's api_credit spend of one pool per UTC day between two instants. */
  meteredSpend(account: string, from: Date, to: Date): Promise<DaySpend[]>
  /** The provider's daily figures of one account from `fromDay`; throws when the table has another shape. */
  reportedSpend(
    account: string,
    fromDay: string,
  ): Promise<{ days: DaySpend[]; refreshedAt: string | null }>
  /** ISO instant of the first gateway row; null while the gateway wrote nothing. */
  gatewayCutover(): Promise<string | null>
  /** Production and eval list-price spend of credit-eligible Claude demand in the last `windowMs` before `now`. */
  creditDemand(query: {
    now: Date
    windowMs: number
    picksReadable: boolean
  }): Promise<{ productionUsd: number; evalUsd: number }>
  /** List-price cost of Claude work that reached IU since the cutover. */
  claudeOnIuUsd(picksReadable: boolean): Promise<number>
}

/** What a group adds to `AppDeps`. */
export type UsagePorts = { usage: UsageSource }
