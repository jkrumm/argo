import { sql, type SQL } from 'drizzle-orm'
import type { Db } from '../db/index.js'
import type { PortalCell } from '../lib/iu-budget.js'
import { buildFilterSql } from '../lib/usage-filters.js'
import { USAGE_ROWS } from '../lib/usage-source.js'
import { DEMAND_PURPOSES, PAYERS, PAYER_EXPR, utcBucket } from '../lib/usage-query.js'
import { SPLIT_UNKNOWN_MODEL_KEY, SPLIT_UNSET_KEY } from '../lib/usage-split.js'
import type {
  CreditCycleRow,
  CreditTable,
  DemandBy,
  DemandPurpose,
  DemandQuery,
  KeyedUsd,
  RhythmMetric,
  UsageSource,
  UsageWindow,
} from '../ports/usage.js'

const rowsOf = <T>(result: unknown) => result as unknown as T[]

// date_bin needs an origin; any fixed instant works, the buckets align to it.
const BIN_ORIGIN = sql`timestamptz '2001-01-01 00:00:00+00'`

/** `YYYY-MM-DDTHH:MM:SS.mmmZ` straight from SQL, so no driver or session setting decides how an instant reads. */
const isoSql = (column: string) =>
  sql.raw(`to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`)

const numberOrNull = (value: unknown): number | null =>
  value === null || value === undefined ? null : Number(value)

const accountFilter = (accounts: string[] | undefined): SQL =>
  accounts && accounts.length > 0
    ? sql`AND account IN (${sql.join(
        accounts.map((a) => sql`${a}`),
        sql`, `,
      )})`
    : sql``

/** Rows billed to the IU key, Athena Teamchat's key excluded: it never counts in any total (spec pass criterion 5). */
const IU_NOT_ATHENA = sql`billing = 'iu' AND iu_key IS DISTINCT FROM 'athena-team'`

/**
 * IU rows the router sent to the passthrough for one of these pick reasons (a request id can carry two
 * picks: a drained retry writes the pool pick first, hence EXISTS and not a join).
 */
const iuPickWithReason = (reasons: readonly string[]) => sql`
  ${IU_NOT_ATHENA} AND EXISTS (
    SELECT 1 FROM usage.gateway_picks p
    WHERE p.request_id = source_id AND p.picked = 'iu-api'
      AND p.reason IN (${sql.join(
        reasons.map((r) => sql`${r}`),
        sql`, `,
      )})
  )`

const cost = sql`COALESCE(cost_usd, (lane_detail->>'costEstimatedUsd')::float8, 0)`

const keyed = (result: unknown): KeyedUsd[] =>
  rowsOf<{ key: string; usd: number }>(result).map((r) => ({ key: r.key, usd: Number(r.usd) }))

// ── Gateway router, demand, split and analytics (moved verbatim from their routes) ─────────────

/** The IU passthrough target of a pick, and the cache table's target for a row billed to the IU key. */
const IU_API = 'iu-api'

/** A model id the Anthropic API serves: `claude-…`, optionally behind a vendor prefix (`anthropic/…`, `anthropic.…`). */
const CLAUDE_MODEL_SQL = sql.raw(
  `(lower(COALESCE(NULLIF(model_norm, ''), model, '')) ~ '(^|[/.])claude')`,
)
const COST_SQL = sql.raw(`COALESCE(cost_usd, (lane_detail->>'costEstimatedUsd')::float8, 0)`)
const ROUTE_FALLBACK_SQL = sql.raw(`(NULLIF(lane_detail->>'routeFallback', '') IS NOT NULL)`)
/** Rows billed to the IU key: the projection maps an `api_key` row with a key to billing `iu`. */
const IU_BILLING_SQL = sql.raw(`billing = 'iu'`)
/** Athena Teamchat's key never counts in any total (spec pass criterion 5). */
const NOT_ATHENA_SQL = sql.raw(`iu_key IS DISTINCT FROM 'athena-team'`)
const FRESH_SQL = sql.raw(
  'input_tokens::bigint + output_tokens::bigint + cache_write_tokens::bigint + reasoning_tokens::bigint',
)

/** `prod` / `eval` / `verify` as stored; `drift`, any other value and an absent purpose are `other`. */
const PURPOSE_SQL = sql.raw(`(CASE lane_detail->>'purpose'
  WHEN 'prod' THEN 'prod' WHEN 'eval' THEN 'eval' WHEN 'verify' THEN 'verify' ELSE 'other' END)`)

/** A closed list of key expressions, so no query value reaches the SQL text. */
const KEY_SQL: Record<DemandBy, SQL> = {
  workflow: sql.raw(`COALESCE(NULLIF(lane_detail->>'workflow', ''), '(unset)')`),
  step: sql.raw(`COALESCE(NULLIF(lane_detail->>'step', ''), '(unset)')`),
  model: sql.raw(`COALESCE(NULLIF(model_norm, ''), '(unknown model)')`),
  // agw's own rows carry who asked as their `caller`; a gateway row has `origin` once agw forwards it.
  origin: sql.raw(`COALESCE(NULLIF(lane_detail->>'origin', ''),
    CASE WHEN source = 'agent-workflows' THEN NULLIF(lane_detail->>'caller', '') END, '(unknown)')`),
  caller: sql.raw(`COALESCE(NULLIF(lane_detail->>'caller', ''), '(unset)')`),
  repo: sql.raw(`COALESCE(NULLIF(project, ''), '(unset)')`),
}

const TWIN_MARGIN_MS = 86_400_000

/**
 * The rows demand reads: the gateway's, plus agent-workflows' own rows (media, tools, and the steps it wrote
 * before the gateway existed) except the ones the gateway recorded too (Gap 6). An agent-workflows row is
 * that duplicate when a gateway row has the same run (`lane_detail.run_id`, else its `run_id` column; the
 * agent-workflows row keeps its run in the `run_id` column, which the projection does not carry), the
 * same model (`model` or `model_raw` of either side equal: the two writers normalise a model id differently,
 * `openai.gpt-6.1-terra` against `gpt-6.1-terra`) and, when both rows carry one, the same step (a run's other
 * step on the same model is not the twin). Both CTEs read the requested range widened by a day on each side,
 * so a call never scans the whole history. Athena team rows are never demand.
 */
function twinsCte(fromIso: string, toIso: string): SQL {
  const lo = new Date(Date.parse(fromIso) - TWIN_MARGIN_MS).toISOString()
  const hi = new Date(Date.parse(toIso) + TWIN_MARGIN_MS).toISOString()
  return sql`
  WITH gateway_runs AS (
    SELECT DISTINCT COALESCE(g.lane_detail->>'run_id', g.run_id) AS run_id, g.model AS model,
           g.model_raw AS model_raw, NULLIF(g.lane_detail->>'step', '') AS step
    FROM usage.records_unique g
    WHERE g.source = 'gateway' AND COALESCE(g.lane_detail->>'run_id', g.run_id) IS NOT NULL
      AND g.ts >= ${lo}::timestamptz AND g.ts <= ${hi}::timestamptz
  ), twins AS (
    SELECT a.source_id
    FROM usage.records_unique a
    JOIN gateway_runs g ON g.run_id = a.run_id
      AND (a.model IN (g.model, g.model_raw) OR a.model_raw IN (g.model, g.model_raw))
      AND (g.step IS NULL OR NULLIF(a.lane_detail->>'step', '') IS NULL
           OR g.step = NULLIF(a.lane_detail->>'step', ''))
    WHERE a.source = 'agent-workflows'
      AND a.ts >= ${lo}::timestamptz AND a.ts <= ${hi}::timestamptz
  )`
}
const DEMAND_ROWS_SQL = sql`
  (source = 'gateway'
    OR (source = 'agent-workflows' AND source_id NOT IN (SELECT source_id FROM twins)))
  AND iu_key IS DISTINCT FROM 'athena-team'`

/** The demand WHERE clause; the twins CTE it reads is built by the caller. */
function demandWhere({ fromIso, toIso, workflow, purposes, payers }: DemandQuery): SQL {
  return sql`
      WHERE ts >= ${fromIso}::timestamptz AND ts <= ${toIso}::timestamptz
        AND ${DEMAND_ROWS_SQL}
        ${workflow === undefined ? sql`` : sql`AND lane_detail->>'workflow' = ${workflow}`}
        ${
          purposes && purposes.length > 0
            ? sql`AND ${PURPOSE_SQL} IN (${sql.join(
                purposes.map((p) => sql`${p}`),
                sql`, `,
              )})`
            : sql``
        }
        ${buildFilterSql({ payer: payers === undefined ? undefined : [...payers] })}`
}

const UNKNOWN_MODEL = '(unknown model)'
const UNSET_TOOL = '(unset)'

const SPLIT_COLUMN = {
  project: 'project',
  sub_tool: 'sub_tool',
  model_norm: 'model_norm',
  lane: 'lane',
} as const

const RHYTHM_METRIC: Record<RhythmMetric, SQL> = {
  cost: sql.raw('COALESCE(SUM(cost_usd), 0)'),
  tokens: sql`COALESCE(SUM(${FRESH_SQL}), 0)`,
  tokens_cache_read: sql.raw('COALESCE(SUM(cache_read_tokens::bigint), 0)'),
}

/** The window of the router's reads, on the `ts` column. */
const windowSql = ({ fromIso, toIso }: UsageWindow): SQL =>
  sql`ts >= ${fromIso}::timestamptz AND ts <= ${toIso}::timestamptz`

function groupColumnSql(groupBy: string) {
  switch (groupBy) {
    case 'source':
      return sql.raw('source')
    case 'machine':
      return sql.raw('machine')
    case 'model_norm':
      return sql.raw('model_norm')
    case 'sub_tool':
      return sql.raw('sub_tool')
    case 'project':
      return sql.raw('project')
    case 'workspace':
      return sql.raw('workspace')
    case 'billing':
      return sql.raw('billing')
    case 'account':
      return sql.raw('account')
    case 'iu_key':
      return sql.raw('iu_key')
    case 'payer':
      return PAYER_EXPR
    case 'outcome':
      return sql.raw('outcome')
    default:
      return sql.raw('source')
  }
}

function metricExpr(metric: string) {
  switch (metric) {
    case 'cost':
      return sql`COALESCE(SUM(cost_usd), 0)`
    case 'tokens':
      // cache_read_tokens excluded: Anthropic reports it as the full accumulated
      // prior context re-read from cache on *every* turn, not a delta, so summing
      // it across rows re-counts the same underlying tokens repeatedly. Only
      // input/output/cache_write/reasoning are genuinely incremental per row.
      return sql`COALESCE(SUM(input_tokens::bigint + output_tokens::bigint + cache_write_tokens::bigint + reasoning_tokens::bigint), 0)`
    // The four token classes are additive and billed separately (see docs/design/usage-tracking.md
    // §Token accounting). Output includes reasoning; cache-read is summed on purpose, each call re-reads.
    case 'tokens_input':
      return sql`COALESCE(SUM(input_tokens::bigint), 0)`
    case 'tokens_output':
      return sql`COALESCE(SUM(output_tokens::bigint + reasoning_tokens::bigint), 0)`
    case 'tokens_cache_read':
      return sql`COALESCE(SUM(cache_read_tokens::bigint), 0)`
    case 'tokens_cache_write':
      return sql`COALESCE(SUM(cache_write_tokens::bigint), 0)`
    case 'errors':
      return sql`COALESCE(SUM(CASE WHEN outcome = 'error' THEN 1 ELSE 0 END), 0)`
    case 'error_rate':
      return sql`SUM(CASE WHEN outcome = 'error' THEN 1 ELSE 0 END)::float / NULLIF(COUNT(*), 0)`
    case 'latency_p95':
      return sql`percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE duration_ms IS NOT NULL)`
    case 'cache_ratio':
      return sql`SUM(cache_read_tokens::bigint)::float / NULLIF(SUM(cache_read_tokens::bigint + input_tokens::bigint), 0)`
    default:
      return sql`COALESCE(SUM(cost_usd), 0)`
  }
}

/** The real `UsageSource`: SELECTs over schema `usage` on the API's pool, nothing else. */
export function createUsageSource(db: Db): UsageSource {
  return {
    async quotaSeries({ fromIso, accounts, bucketMinutes }) {
      const accountSql = accountFilter(accounts)
      const width = `${bucketMinutes} minutes`
      const bin = (column: SQL) => sql`date_bin(${width}::interval, ${column}, ${BIN_ORIGIN})`

      const [pointRows, resetRows] = await Promise.all([
        db.execute(sql`
          SELECT account,
                 extract(epoch FROM bucket)::bigint AS epoch,
                 five_hour_pct,
                 seven_day_pct
          FROM (
            SELECT DISTINCT ON (account, bucket) account, bucket, five_hour_pct, seven_day_pct
            FROM (
              SELECT account, ${bin(sql`sampled_at`)} AS bucket, sampled_at, five_hour_pct, seven_day_pct
              FROM usage.quota_samples
              WHERE sampled_at >= ${fromIso}::timestamptz AND sampled_at <= now() ${accountSql}
            ) s
            ORDER BY account, bucket, sampled_at DESC
          ) last
          ORDER BY account, bucket
        `),
        db.execute(sql`
          SELECT DISTINCT account, win, extract(epoch FROM at)::bigint AS epoch
          FROM (
            SELECT account, 'five_hour' AS win,
                   ${bin(sql`five_hour_resets_at`)} AS at,
                   five_hour_resets_at AS raw
            FROM usage.quota_samples
            WHERE sampled_at >= ${fromIso}::timestamptz AND sampled_at <= now() ${accountSql}
              AND five_hour_resets_at IS NOT NULL
            UNION ALL
            SELECT account, 'seven_day' AS win,
                   ${bin(sql`seven_day_resets_at`)} AS at,
                   seven_day_resets_at AS raw
            FROM usage.quota_samples
            WHERE sampled_at >= ${fromIso}::timestamptz AND sampled_at <= now() ${accountSql}
              AND seven_day_resets_at IS NOT NULL
          ) r
          WHERE raw >= ${fromIso}::timestamptz AND raw <= now()
          ORDER BY epoch, account, win
        `),
      ])

      return {
        points: rowsOf<{
          account: string
          epoch: unknown
          five_hour_pct: number | null
          seven_day_pct: number | null
        }>(pointRows).map((r) => ({
          account: r.account,
          epoch: Number(r.epoch),
          fiveHourPct: numberOrNull(r.five_hour_pct),
          sevenDayPct: numberOrNull(r.seven_day_pct),
        })),
        resets: rowsOf<{ account: string; win: string; epoch: unknown }>(resetRows).map((r) => ({
          account: r.account,
          window: r.win === 'five_hour' ? ('five_hour' as const) : ('seven_day' as const),
          epoch: Number(r.epoch),
        })),
      }
    },

    async latestQuota(accounts) {
      // The newest sample per account; the key has no row id, so machine breaks a same-instant tie.
      return rowsOf<{
        account: string
        sampledAt: string
        fiveHourPct: number | null
        sevenDayPct: number | null
        sevenDayResetsAt: string | null
        authOk: boolean | null
      }>(
        await db.execute(sql`
          SELECT DISTINCT ON (account)
                 account,
                 sampled_at AS "sampledAt",
                 five_hour_pct AS "fiveHourPct",
                 seven_day_pct AS "sevenDayPct",
                 seven_day_resets_at AS "sevenDayResetsAt",
                 auth_ok AS "authOk"
          FROM usage.quota_samples
          WHERE sampled_at <= now() ${accountFilter(accounts)}
          ORDER BY account, sampled_at DESC, machine DESC
        `),
      )
    },

    async pickSummary({ fromIso, bucketHours, groupBy }) {
      const width = `${bucketHours} hours`
      const [countRows, seriesRows] = await Promise.all([
        db.execute(sql`
          SELECT lane, picked, reason, count(*)::int AS n, count(*) FILTER (WHERE stale)::int AS stale_n
          FROM usage.account_picks
          WHERE ts >= ${fromIso}::timestamptz AND ts <= now()
          GROUP BY lane, picked, reason
          ORDER BY lane, picked, reason
        `),
        db.execute(sql`
          SELECT extract(epoch FROM date_bin(${width}::interval, ts, ${BIN_ORIGIN}))::bigint AS epoch,
                 ${groupBy === 'reason' ? sql.raw('reason') : sql.raw('picked')} AS picked,
                 count(*)::int AS n
          FROM usage.account_picks
          WHERE ts >= ${fromIso}::timestamptz AND ts <= now()
          GROUP BY 1, 2
          ORDER BY 1, 2
        `),
      ])
      return {
        counts: rowsOf<{
          lane: string
          picked: string
          reason: string
          n: number
          stale_n: number
        }>(countRows).map((r) => ({
          lane: r.lane,
          picked: r.picked,
          reason: r.reason,
          count: Number(r.n),
          staleCount: Number(r.stale_n),
        })),
        series: rowsOf<{ epoch: unknown; picked: string; n: number }>(seriesRows).map((r) => ({
          epoch: Number(r.epoch),
          key: r.picked,
          count: Number(r.n),
        })),
      }
    },

    async picks(fromIso) {
      return rowsOf<{
        ts: string | Date
        lane: string
        picked: string
        reason: string
        stale: boolean
        snapshot: unknown
      }>(
        await db.execute(sql`
          SELECT ts, lane, picked, reason, stale, snapshot
          FROM usage.account_picks
          WHERE ts >= ${fromIso}::timestamptz AND ts <= now()
          ORDER BY ts
        `),
      )
    },

    async quotaWindows(fromIso) {
      const rows = await db.execute(sql`
        WITH w AS (
          SELECT account, 'five_hour' AS win, date_trunc('minute', five_hour_resets_at) AS reset_at,
                 (array_agg(five_hour_pct ORDER BY sampled_at DESC) FILTER (WHERE five_hour_pct IS NOT NULL))[1] AS pct,
                 max(sampled_at) FILTER (WHERE five_hour_pct IS NOT NULL) AS last_sample
          FROM usage.quota_samples
          WHERE five_hour_resets_at >= ${fromIso}::timestamptz AND five_hour_resets_at <= now()
            AND sampled_at < five_hour_resets_at
            AND sampled_at >= ${fromIso}::timestamptz - interval '5 hours'
          GROUP BY 1, 2, 3
          UNION ALL
          SELECT account, 'seven_day', date_trunc('minute', seven_day_resets_at),
                 (array_agg(seven_day_pct ORDER BY sampled_at DESC) FILTER (WHERE seven_day_pct IS NOT NULL))[1],
                 max(sampled_at) FILTER (WHERE seven_day_pct IS NOT NULL)
          FROM usage.quota_samples
          WHERE seven_day_resets_at >= ${fromIso}::timestamptz AND seven_day_resets_at <= now()
            AND sampled_at < seven_day_resets_at
            AND sampled_at >= ${fromIso}::timestamptz - interval '7 days'
          GROUP BY 1, 2, 3
        )
        , n AS (
          SELECT w.*, lead(w.reset_at) OVER (PARTITION BY w.account, w.win ORDER BY w.reset_at) AS next_reset
          FROM w
        )
        SELECT n.account, n.win, n.reset_at, n.pct, n.last_sample,
               CASE WHEN n.win = 'five_hour' THEN (
                 SELECT min(p.ts) FROM usage.account_picks p
                 WHERE p.picked = n.account AND p.ts >= n.reset_at
                   AND p.ts < COALESCE(n.next_reset, now())
               ) END AS first_pick
        FROM n
        ORDER BY n.reset_at, n.account, n.win
      `)
      return rowsOf<Record<string, unknown>>(rows).map((r) => ({
        account: String(r['account']),
        window: r['win'] === 'five_hour' ? ('five_hour' as const) : ('seven_day' as const),
        resetAt: r['reset_at'] as string | Date,
        pct: numberOrNull(r['pct']),
        lastSample: (r['last_sample'] ?? null) as string | Date | null,
        firstPick: (r['first_pick'] ?? null) as string | Date | null,
      }))
    },

    async latestPortalDay(iuKey) {
      const [row] = rowsOf<{ day: string | null; fetched_at: string | null }>(
        await db.execute(sql`
          SELECT max(day)::text AS day, max(fetched_at)::text AS fetched_at FROM usage.iu_portal_cost
          WHERE iu_key = ${iuKey}
        `),
      )
      return row?.day && row.fetched_at ? { day: row.day, fetchedAt: row.fetched_at } : null
    },

    async earliestPortalDay(iuKey) {
      const [row] = rowsOf<{ day: string | null }>(
        await db.execute(
          sql`SELECT min(day)::text AS day FROM usage.iu_portal_cost WHERE iu_key = ${iuKey}`,
        ),
      )
      return row?.day ?? null
    },

    async portalCells(iuKey, afterDay) {
      return rowsOf<{ day: string; label: string; usd: number }>(
        await db.execute(sql`
          SELECT day::text AS day, label, SUM(cost_usd)::float AS usd
          FROM usage.iu_portal_cost
          WHERE iu_key = ${iuKey} AND day > ${afterDay}::date
          GROUP BY day, label
        `),
      ).map((r): PortalCell => ({ day: r.day, label: r.label, usd: Number(r.usd) }))
    },

    async portalReconcile({ iuKey, from, today }) {
      const [portalDays, portalModels, trackedDays, trackedModels, unpriced] = await Promise.all([
        db.execute(sql`
          SELECT day::text AS key, SUM(cost_usd)::float AS usd FROM usage.iu_portal_cost
          WHERE iu_key = ${iuKey} AND day BETWEEN ${from}::date AND ${today}::date GROUP BY day
        `),
        db.execute(sql`
          SELECT COALESCE(model, label) AS key, SUM(cost_usd)::float AS usd FROM usage.iu_portal_cost
          WHERE iu_key = ${iuKey} AND day BETWEEN ${from}::date AND ${today}::date GROUP BY 1
        `),
        // Portal days are UTC, so tracked rows bucket on the UTC day too.
        db.execute(sql`
          SELECT (${utcBucket('day', sql`ts`)})::date::text AS key, COALESCE(SUM(cost_usd), 0)::float AS usd
          FROM ${USAGE_ROWS}
          WHERE billing = 'iu' AND iu_key = ${iuKey}
            AND (${utcBucket('day', sql`ts`)})::date BETWEEN ${from}::date AND ${today}::date
          GROUP BY 1
        `),
        db.execute(sql`
          SELECT COALESCE(model_norm, model, '(unknown model)') AS key, COALESCE(SUM(cost_usd), 0)::float AS usd
          FROM ${USAGE_ROWS}
          WHERE billing = 'iu' AND iu_key = ${iuKey}
            AND (${utcBucket('day', sql`ts`)})::date BETWEEN ${from}::date AND ${today}::date
          GROUP BY 1
        `),
        db.execute(sql`
          SELECT COUNT(*)::int AS n FROM ${USAGE_ROWS}
          WHERE billing = 'iu' AND iu_key = ${iuKey} AND cost_usd IS NULL
            AND (${utcBucket('day', sql`ts`)})::date BETWEEN ${from}::date AND ${today}::date
        `),
      ])
      return {
        portalDays: keyed(portalDays),
        portalModels: keyed(portalModels),
        trackedDays: keyed(trackedDays),
        trackedModels: keyed(trackedModels),
        unpricedRows: Number(rowsOf<{ n: number }>(unpriced)[0]?.n ?? 0),
      }
    },

    async tableReadable(table: CreditTable) {
      const [row] = rowsOf<{ readable: boolean }>(
        await db.execute(sql`
          SELECT CASE WHEN to_regclass(${`usage.${table}`}::text) IS NULL THEN false
                      ELSE has_table_privilege(to_regclass(${`usage.${table}`}::text), 'SELECT') END AS readable
        `),
      )
      return row?.readable === true
    },

    async creditCycles() {
      const rows = rowsOf<Record<string, unknown>>(
        await db.execute(sql`
          SELECT account, ${isoSql('cycle_start')} AS cycle_start, ${isoSql('cycle_end')} AS cycle_end,
                 grant_usd::float8 AS grant_usd, reconciled_usd::float8 AS reconciled_usd,
                 unspent_usd::float8 AS unspent_usd, ${isoSql('closed_at')} AS closed_at
          FROM usage.credit_cycles
          ORDER BY account, cycle_start DESC
        `),
      )
      return rows.map((r): CreditCycleRow => ({
        account: String(r['account']),
        cycleStart: r['cycle_start'] === null ? null : String(r['cycle_start'] as unknown),
        cycleEnd: r['cycle_end'] === null ? null : String(r['cycle_end'] as unknown),
        grantUsd: Number(r['grant_usd']),
        closedAt: r['closed_at'] === null ? null : String(r['closed_at'] as unknown),
        reconciledUsd: numberOrNull(r['reconciled_usd']),
        unspentUsd: numberOrNull(r['unspent_usd']),
      }))
    },

    async meteredSpend(account, from, to) {
      const rows = rowsOf<Record<string, unknown>>(
        await db.execute(sql`
          SELECT to_char(${utcBucket('day', sql`ts`)}, 'YYYY-MM-DD') AS day,
                 COALESCE(SUM(COALESCE(cost_usd, (lane_detail->>'costEstimatedUsd')::float8)), 0)::float8 AS usd
          FROM ${USAGE_ROWS}
          WHERE source = 'gateway' AND billing = 'api_credit' AND account = ${account}
            AND ts >= ${from.toISOString()}::timestamptz AND ts <= ${to.toISOString()}::timestamptz
          GROUP BY 1
          ORDER BY 1
        `),
      )
      return rows.map((r) => ({ day: String(r['day']), usd: Number(r['usd']) }))
    },

    async reportedSpend(account, fromDay) {
      const [days, refreshed] = await Promise.all([
        db.execute(sql`
          SELECT to_char(day, 'YYYY-MM-DD') AS day, SUM(cost_usd)::float8 AS usd
          FROM usage.platform_cost
          WHERE account = ${account} AND day >= ${fromDay}::date
          GROUP BY day
          ORDER BY day
        `),
        db.execute(
          sql`SELECT ${isoSql('max(refreshed_at)')} AS refreshed_at FROM usage.platform_cost WHERE account = ${account}`,
        ),
      ])
      const refreshedAt = rowsOf<Record<string, unknown>>(refreshed)[0]?.['refreshed_at']
      return {
        days: rowsOf<Record<string, unknown>>(days).map((r) => ({
          day: String(r['day']),
          usd: Number(r['usd']),
        })),
        refreshedAt:
          refreshedAt === null || refreshedAt === undefined ? null : String(refreshedAt as unknown),
      }
    },

    async gatewayCutover() {
      const [row] = rowsOf<Record<string, unknown>>(
        await db.execute(
          sql`SELECT ${isoSql('min(ts)')} AS first_ts FROM ${USAGE_ROWS} WHERE source = 'gateway'`,
        ),
      )
      const first = row?.['first_ts']
      return first === null || first === undefined ? null : String(first as unknown)
    },

    async creditDemand({ now, windowMs, picksReadable }) {
      const eligible = picksReadable
        ? sql`(billing = 'api_credit' OR (${iuPickWithReason(['no-pool', 'drained-retry'])}))`
        : sql`billing = 'api_credit'`
      const [row] = rowsOf<Record<string, unknown>>(
        await db.execute(sql`
          SELECT
            COALESCE(SUM(${cost}) FILTER (WHERE COALESCE(lane_detail->>'purpose', '') <> 'eval'), 0)::float8 AS production_usd,
            COALESCE(SUM(${cost}) FILTER (WHERE lane_detail->>'purpose' = 'eval'), 0)::float8 AS eval_usd
          FROM ${USAGE_ROWS}
          WHERE source = 'gateway' AND ${eligible}
            AND ts >= ${new Date(now.getTime() - windowMs).toISOString()}::timestamptz
            AND ts <= ${now.toISOString()}::timestamptz
        `),
      )
      return {
        productionUsd: Number(row?.['production_usd'] ?? 0),
        evalUsd: Number(row?.['eval_usd'] ?? 0),
      }
    },

    async claudeOnIuUsd(picksReadable) {
      const byPick = picksReadable
        ? sql`(${iuPickWithReason(['claude-code', 'no-pool', 'drained-retry'])})`
        : sql`false`
      const [row] = rowsOf<Record<string, unknown>>(
        await db.execute(sql`
          SELECT COALESCE(SUM(${cost}), 0)::float8 AS usd
          FROM ${USAGE_ROWS}
          WHERE source = 'gateway'
            AND (${byPick} OR (${IU_NOT_ATHENA} AND COALESCE(lane_detail->>'routeFallback', '') <> ''))
        `),
      )
      return Number(row?.['usd'] ?? 0)
    },

    async gatewayPicks(window) {
      const rows = await db.execute(sql`
            SELECT to_char(${utcBucket('day', sql`ts`)}, 'YYYY-MM-DD') AS day, picked, reason, COUNT(*)::int AS n
            FROM usage.gateway_picks
            WHERE ${windowSql(window)}
            GROUP BY 1, 2, 3
          `)
      return rowsOf<{ day: string; picked: string; reason: string; n: number }>(rows).map((r) => ({
        day: String(r.day),
        picked: String(r.picked),
        reason: String(r.reason),
        count: Number(r.n),
      }))
    },

    async gatewayIuRows({ picksReadable, ...window }) {
      // One pick per request is the reason: a request refused by a pool and re-picked has two, and the IU one is the
      // outcome that put the row on the key.
      const rows = rowsOf<Record<string, unknown>>(
        await db.execute(sql`
        SELECT to_char(${utcBucket('day', sql`ts`)}, 'YYYY-MM-DD') AS day,
               ${CLAUDE_MODEL_SQL} AS claude,
               (lane_detail->>'purpose' = 'eval') AS eval_purpose,
               ${ROUTE_FALLBACK_SQL} AS route_fallback,
               ${picksReadable ? sql`pick.reason` : sql`NULL::text`} AS reason,
               COALESCE(SUM(${COST_SQL}), 0)::float8 AS usd,
               COUNT(*)::int AS requests
        FROM ${USAGE_ROWS}
        ${
          picksReadable
            ? sql`LEFT JOIN LATERAL (
                SELECT p.reason FROM usage.gateway_picks p
                WHERE p.request_id = usage_record.source_id
                ORDER BY (p.picked = ${IU_API}) DESC, p.ts DESC
                LIMIT 1
              ) pick ON true`
            : sql``
        }
        WHERE usage_record.source = 'gateway' AND ${IU_BILLING_SQL} AND ${NOT_ATHENA_SQL}
          AND ${windowSql(window)}
        GROUP BY 1, 2, 3, 4, 5
      `),
      )
      return rows.map((r) => ({
        day: String(r['day']),
        claude: r['claude'] === true,
        evalPurpose: r['eval_purpose'] === true,
        routeFallback: r['route_fallback'] === true,
        reason:
          r['reason'] === null || r['reason'] === undefined ? null : String(r['reason'] as unknown),
        usd: Number(r['usd']),
        requests: Number(r['requests']),
      }))
    },

    async gatewayCache(window) {
      const rows = rowsOf<Record<string, unknown>>(
        await db.execute(sql`
        SELECT COALESCE(NULLIF(lane_detail->>'caller', ''), '(unset)') AS caller,
               (CASE WHEN billing = 'api_credit' THEN COALESCE(account, 'unknown')
                     WHEN ${IU_BILLING_SQL} THEN ${IU_API}
                     ELSE 'unknown' END) AS target,
               COUNT(*)::int AS requests,
               COALESCE(SUM(input_tokens::bigint), 0)::float8 AS input,
               COALESCE(SUM(cache_read_tokens::bigint), 0)::float8 AS cache_read,
               COALESCE(SUM(cache_write_tokens::bigint), 0)::float8 AS cache_write
        FROM ${USAGE_ROWS}
        WHERE source = 'gateway' AND ${NOT_ATHENA_SQL} AND ${windowSql(window)}
        GROUP BY 1, 2
      `),
      )
      return rows.map((r) => ({
        caller: String(r['caller']),
        target: String(r['target']),
        requests: Number(r['requests']),
        input: Number(r['input']),
        cacheRead: Number(r['cache_read']),
        cacheWrite: Number(r['cache_write']),
      }))
    },

    async gatewayRouteFallbackMeasured() {
      const [row] = rowsOf<{ measured: boolean }>(
        await db.execute(sql`
        SELECT EXISTS (
          SELECT 1 FROM ${USAGE_ROWS} WHERE source = 'gateway' AND jsonb_exists(lane_detail, 'routeFallback')
        ) AS measured
      `),
      )
      return row?.measured === true
    },

    async gatewayLastRequest() {
      const [row] = rowsOf<{ last_ts: string | null }>(
        await db.execute(
          sql`SELECT to_char(max(ts) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS last_ts FROM ${USAGE_ROWS} WHERE source = 'gateway'`,
        ),
      )
      return row?.last_ts ?? null
    },

    async demandRows(query) {
      const cte = twinsCte(query.fromIso, query.toIso)
      const payerColumns = PAYERS.map(
        (p, i) =>
          sql`COALESCE(SUM(${COST_SQL}) FILTER (WHERE ${PAYER_EXPR} = ${p}), 0)::float8 AS ${sql.raw(`payer_${i}`)}`,
      )
      const purposeColumns = DEMAND_PURPOSES.map(
        (p) =>
          sql`COALESCE(SUM(${COST_SQL}) FILTER (WHERE ${PURPOSE_SQL} = ${p}), 0)::float8 AS ${sql.raw(`purpose_${p}`)}`,
      )
      const raw = rowsOf<Record<string, unknown>>(
        await db.execute(sql`
        ${cte}
        SELECT ${KEY_SQL[query.by]} AS key,
               COALESCE(SUM(${COST_SQL}), 0)::float8 AS usd,
               COALESCE(SUM(${FRESH_SQL}), 0)::float8 AS fresh,
               COALESCE(SUM(cache_read_tokens::bigint), 0)::float8 AS cache_read,
               COUNT(*)::int AS requests,
               COUNT(DISTINCT NULLIF(lane_detail->>'run_id', ''))::int AS runs,
               ${sql.join(purposeColumns, sql`, `)},
               ${sql.join(payerColumns, sql`, `)}
        FROM ${USAGE_ROWS}
        ${demandWhere(query)}
        GROUP BY 1
      `),
      )
      return raw.map((r) => ({
        key: String(r['key']),
        usd: Number(r['usd']),
        fresh: Number(r['fresh']),
        cacheRead: Number(r['cache_read']),
        requests: Number(r['requests']),
        runs: Number(r['runs']),
        byPurpose: Object.fromEntries(
          DEMAND_PURPOSES.map((p) => [p, Number(r[`purpose_${p}`])]),
        ) as Record<DemandPurpose, number>,
        byPayer: Object.fromEntries(PAYERS.map((p, i) => [p, Number(r[`payer_${i}`])])),
      }))
    },

    async demandRuns({ keys, ...query }) {
      const [folded] = rowsOf<{ runs: number }>(
        await db.execute(sql`
          ${twinsCte(query.fromIso, query.toIso)}
          SELECT COUNT(DISTINCT NULLIF(lane_detail->>'run_id', ''))::int AS runs
          FROM ${USAGE_ROWS}
          ${demandWhere(query)}
            AND ${KEY_SQL[query.by]} IN (${sql.join(
              keys.map((k) => sql`${k}`),
              sql`, `,
            )})
        `),
      )
      return Number(folded?.runs ?? 0)
    },

    async splitCells({ fromIso, currentFromIso, toIso, by, filters }) {
      const col = sql.raw(SPLIT_COLUMN[by])
      // A model-less row (Athena teamchat reports cost without a model) reads like the flow's "(unknown model)".
      const emptyKey = by === 'model_norm' ? SPLIT_UNKNOWN_MODEL_KEY : SPLIT_UNSET_KEY
      const cur = sql`ts >= ${currentFromIso}`
      const raw = rowsOf<Record<string, unknown>>(
        await db.execute(sql`
          SELECT
            COALESCE(NULLIF(${col}, ''), ${emptyKey}) AS key,
            ${PAYER_EXPR} AS payer,
            COALESCE(SUM(cost_usd) FILTER (WHERE ${cur}), 0)::float AS cost,
            COALESCE(SUM(${FRESH_SQL}) FILTER (WHERE ${cur}), 0)::float AS fresh,
            COALESCE(SUM(cache_read_tokens::bigint) FILTER (WHERE ${cur}), 0)::float AS cache_read,
            COALESCE(SUM(output_tokens::bigint + reasoning_tokens::bigint) FILTER (WHERE ${cur}), 0)::float AS output,
            (COUNT(*) FILTER (WHERE ${cur}))::int AS calls,
            COALESCE(SUM(cost_usd) FILTER (WHERE ts < ${currentFromIso}), 0)::float AS prior_cost,
            COALESCE(SUM(${FRESH_SQL}) FILTER (WHERE ts < ${currentFromIso}), 0)::float AS prior_fresh
          FROM ${USAGE_ROWS}
          WHERE ts >= ${fromIso} AND ts <= ${toIso}
            ${buildFilterSql(filters)}
          GROUP BY 1, 2
        `),
      )
      return raw.map((r) => ({
        key: String(r['key']),
        payer: String(r['payer']),
        cost: Number(r['cost']),
        fresh: Number(r['fresh']),
        cacheRead: Number(r['cache_read']),
        output: Number(r['output']),
        calls: Number(r['calls']),
        priorCost: Number(r['prior_cost']),
        priorFresh: Number(r['prior_fresh']),
      }))
    },

    async rhythmCells({ fromIso, toIso, tz, metric, filters }) {
      const local = sql`(ts AT TIME ZONE ${tz})`
      const raw = rowsOf<Record<string, unknown>>(
        await db.execute(sql`
          SELECT
            (extract(isodow FROM ${local})::int - 1) AS dow,
            extract(hour FROM ${local})::int AS hour,
            ${RHYTHM_METRIC[metric]}::float AS value
          FROM ${USAGE_ROWS}
          WHERE ts >= ${fromIso} AND ts <= ${toIso}
            ${buildFilterSql(filters)}
          GROUP BY 1, 2
        `),
      )
      return raw.map((r) => ({
        dow: Number(r['dow']),
        hour: Number(r['hour']),
        value: Number(r['value']),
      }))
    },

    async flowRows({ fromIso, toIso, filters }) {
      const raw = rowsOf<Record<string, unknown>>(
        await db.execute(sql`
          SELECT
            source,
            COALESCE(sub_tool, ${UNSET_TOOL}) AS sub_tool,
            COALESCE(model_norm, ${UNKNOWN_MODEL}) AS model,
            COALESCE(SUM(cost_usd), 0)::float AS cost,
            COALESCE(SUM(input_tokens::bigint), 0)::float AS input,
            COALESCE(SUM(output_tokens::bigint), 0)::float AS output,
            COALESCE(SUM(cache_read_tokens::bigint), 0)::float AS cache_read,
            COALESCE(SUM(cache_write_tokens::bigint), 0)::float AS cache_write,
            COALESCE(SUM(reasoning_tokens::bigint), 0)::float AS reasoning,
            COUNT(*)::int AS calls
          FROM ${USAGE_ROWS}
          WHERE ts >= ${fromIso} AND ts <= ${toIso}
            ${buildFilterSql(filters)}
          GROUP BY source, 2, 3
        `),
      )
      return raw.map((r) => ({
        source: String(r['source']),
        subTool: String(r['sub_tool']),
        model: String(r['model']),
        cost: Number(r['cost']),
        input: Number(r['input']),
        output: Number(r['output']),
        cacheRead: Number(r['cache_read']),
        cacheWrite: Number(r['cache_write']),
        reasoning: Number(r['reasoning']),
        calls: Number(r['calls']),
      }))
    },

    async summary() {
      const [bySourceRows, totalRows] = await Promise.all([
        db.execute(sql`
          SELECT source, COUNT(*)::int AS count FROM ${USAGE_ROWS} GROUP BY source
        `),
        db.execute(sql`
          SELECT COUNT(*)::int AS count, MAX(ts)::text AS max_ts FROM ${USAGE_ROWS}
        `),
      ])
      const totalRow = rowsOf<{ count: number; max_ts: string | null }>(totalRows)[0]
      return {
        total: Number(totalRow?.count ?? 0),
        bySource: rowsOf<{ source: string; count: number }>(bySourceRows).map((r) => ({
          source: r.source,
          count: Number(r.count),
        })),
        maxTs: totalRow?.max_ts ?? null,
      }
    },

    async timeseries({ fromIso, toIso, grain, metric, groupBy, filters }) {
      const interval = sql.raw(`interval '1 ${grain}'`)
      // Day and week buckets are dates (`2026-10-21`); hour buckets are UTC instants (`2026-10-21T14:00:00Z`).
      const bucketType = sql.raw(grain === 'hour' ? 'timestamp' : 'date')
      const bucketText =
        grain === 'hour'
          ? sql.raw(`to_char(b.bucket, 'YYYY-MM-DD"T"HH24":00:00Z"')`)
          : sql.raw('b.bucket::text')
      const filterSql = buildFilterSql(filters)
      const mExpr = metricExpr(metric)

      if (groupBy === 'none') {
        const rows = await db.execute(sql`
        WITH buckets AS (
          SELECT generate_series(
            ${utcBucket(grain, sql`${fromIso}::timestamptz`)},
            ${utcBucket(grain, sql`${toIso}::timestamptz`)},
            ${interval}
          )::${bucketType} AS bucket
        ),
        data AS (
          SELECT
            ${utcBucket(grain, sql`ts`)}::${bucketType} AS bucket,
            ${mExpr} AS value
          FROM ${USAGE_ROWS}
          WHERE ts >= ${fromIso} AND ts <= ${toIso}
            ${filterSql}
          GROUP BY 1
        )
        SELECT ${bucketText} AS bucket, d.value
        FROM buckets b
        LEFT JOIN data d ON d.bucket = b.bucket
        ORDER BY b.bucket
        `)

        return rowsOf<{ bucket: string; value: unknown }>(rows).map((r) => ({
          bucket: r.bucket,
          groupKey: null,
          value: r.value,
        }))
      }

      const col = groupColumnSql(groupBy)
      const rows = await db.execute(sql`
        WITH buckets AS (
          SELECT generate_series(
            ${utcBucket(grain, sql`${fromIso}::timestamptz`)},
            ${utcBucket(grain, sql`${toIso}::timestamptz`)},
            ${interval}
          )::${bucketType} AS bucket
        ),
        data AS (
          SELECT
            ${utcBucket(grain, sql`ts`)}::${bucketType} AS bucket,
            COALESCE(${col}, '(unset)') AS group_key,
            ${mExpr} AS value
          FROM ${USAGE_ROWS}
          WHERE ts >= ${fromIso} AND ts <= ${toIso}
            ${filterSql}
          GROUP BY 1, 2
        )
        SELECT ${bucketText} AS bucket, d.group_key, d.value
        FROM buckets b
        LEFT JOIN data d ON d.bucket = b.bucket
        ORDER BY b.bucket, d.group_key
      `)
      return rowsOf<{ bucket: string; group_key: string | null; value: unknown }>(rows).map(
        (r) => ({
          bucket: r.bucket,
          groupKey: r.group_key,
          value: r.value,
        }),
      )
    },
  }
}
