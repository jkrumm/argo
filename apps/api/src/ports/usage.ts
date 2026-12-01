import type { PortalCell } from '../lib/iu-budget.js'
import type { IuKey } from '../lib/iu-keys.js'
import type { DaySpend } from '../lib/usage-pace.js'
import type { DEMAND_BY, DEMAND_PURPOSES } from '../lib/usage-query.js'
import type { SplitCell } from '../lib/usage-split.js'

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

// ── Gateway router, demand, split and analytics ──────────────────────────────────────────────

/** A window of the `ts` column, as ISO instants. */
export interface UsageWindow {
  fromIso: string
  toIso: string
}

/** Filter lists of the usage reads; the adapter turns them into SQL. */
export interface UsageFilters {
  sources?: string[] | undefined
  machines?: string[] | undefined
  billing?: string[] | undefined
  workspace?: string[] | undefined
  account?: string[] | undefined
  iuKey?: string[] | undefined
  payer?: string[] | undefined
  project?: string[] | undefined
  subTool?: string[] | undefined
}

export type DemandBy = (typeof DEMAND_BY)[number]
export type DemandPurpose = (typeof DEMAND_PURPOSES)[number]

/** `gateway_picks` counted per UTC day, picked and reason. */
export interface GatewayPickRow {
  day: string
  picked: string
  reason: string
  count: number
}

/** The gateway's rows billed to the IU key, per UTC day and the facts the cause rule reads. */
export interface GatewayIuRow {
  day: string
  claude: boolean
  evalPurpose: boolean
  routeFallback: boolean
  /** The reason of the pick that answered the request; null without a readable pick. */
  reason: string | null
  usd: number
  requests: number
}

export interface GatewayCacheRow {
  caller: string
  target: string
  requests: number
  input: number
  cacheRead: number
  cacheWrite: number
}

export interface DemandQuery extends UsageWindow {
  by: DemandBy
  workflow?: string | undefined
  purposes?: readonly DemandPurpose[] | undefined
  payers?: readonly string[] | undefined
}

export interface DemandKeyRow {
  key: string
  usd: number
  fresh: number
  cacheRead: number
  requests: number
  runs: number
  /** Cost per purpose bucket, all four present (zero when none). */
  byPurpose: Record<DemandPurpose, number>
  /** Cost per payer, every payer present (zero when none). */
  byPayer: Record<string, number>
}

export type SplitBy = 'project' | 'sub_tool' | 'model_norm' | 'lane'

export interface SplitQuery {
  /** The scan start: the prior window's start when it is comparable, else the current window's. */
  fromIso: string
  /** The current window's start; cells before it are the prior totals. */
  currentFromIso: string
  toIso: string
  by: SplitBy
  filters: UsageFilters
}

export type RhythmMetric = 'cost' | 'tokens' | 'tokens_cache_read'

export interface RhythmQuery extends UsageWindow {
  /** A zone Postgres knows; the use case checks it before it gets here. */
  tz: string
  metric: RhythmMetric
  filters: UsageFilters
}

export interface RhythmRow {
  dow: number
  hour: number
  value: number
}

export interface FlowRow {
  source: string
  subTool: string
  model: string
  cost: number
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  reasoning: number
  calls: number
}

// ── Totals and the timeseries ─────────────────────────────────────────────────────────────────

export interface UsageSummaryRows {
  total: number
  bySource: Array<{ source: string; count: number }>
  maxTs: string | null
}

/** The filters of `/usage/timeseries`; an absent or empty list filters nothing. */
export interface UsageFilters {
  sources?: string[] | undefined
  machines?: string[] | undefined
  billing?: string[] | undefined
  workspace?: string[] | undefined
  account?: string[] | undefined
  iuKey?: string[] | undefined
  payer?: string[] | undefined
  project?: string[] | undefined
}

export interface TimeseriesQuery {
  fromIso: string
  toIso: string
  grain: 'hour' | 'day' | 'week'
  metric: string
  /** A column name of the closed list the route validates, or `none`. */
  groupBy: string
  filters: UsageFilters
}

/** One cell of the zero-filled bucket grid; `groupKey` is null for `groupBy: none` and for an empty bucket. */
export interface TimeseriesRow {
  bucket: string
  groupKey: string | null
  value: unknown
}

export type UsageSource = {
  /** Row count of the unique usage records, the count per source and the newest timestamp. */
  summary(): Promise<UsageSummaryRows>
  /** The metric per bucket (and group) over a window, every bucket of the window present. */
  timeseries(query: TimeseriesQuery): Promise<TimeseriesRow[]>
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

  /** `gateway_picks` per UTC day, picked and reason, in the window. Read only when `tableReadable('gateway_picks')`. */
  gatewayPicks(query: UsageWindow): Promise<GatewayPickRow[]>
  /** The gateway's IU-key rows per UTC day. The pick reason is joined only when `picksReadable`; otherwise null. */
  gatewayIuRows(query: UsageWindow & { picksReadable: boolean }): Promise<GatewayIuRow[]>
  gatewayCache(query: UsageWindow): Promise<GatewayCacheRow[]>
  /** True once any gateway row carries `lane_detail.routeFallback`, the key present even when null. */
  gatewayRouteFallbackMeasured(): Promise<boolean>
  /** ISO instant of the newest gateway row, whatever the range; null when there is none. */
  gatewayLastRequest(): Promise<string | null>

  demandRows(query: DemandQuery): Promise<DemandKeyRow[]>
  /** Distinct `run_id` among the demand rows of `keys`. */
  demandRuns(query: DemandQuery & { keys: string[] }): Promise<number>

  splitCells(query: SplitQuery): Promise<SplitCell[]>
  rhythmCells(query: RhythmQuery): Promise<RhythmRow[]>
  flowRows(query: UsageWindow & { filters: UsageFilters }): Promise<FlowRow[]>
}

/** What a group adds to `AppDeps`. */
export type UsagePorts = { usage: UsageSource }
