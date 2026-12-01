import { sql, type SQL } from 'drizzle-orm'
import type { Db } from '../db/index.js'
import type { PortalCell } from '../lib/iu-budget.js'
import { USAGE_ROWS } from '../lib/usage-source.js'
import { utcBucket } from '../lib/usage-query.js'
import type { CreditCycleRow, CreditTable, KeyedUsd, UsageSource } from '../ports/usage.js'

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
        cycleStart: r['cycle_start'] === null ? null : String(r['cycle_start']),
        cycleEnd: r['cycle_end'] === null ? null : String(r['cycle_end']),
        grantUsd: Number(r['grant_usd']),
        closedAt: r['closed_at'] === null ? null : String(r['closed_at']),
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
        refreshedAt: refreshedAt === null || refreshedAt === undefined ? null : String(refreshedAt),
      }
    },

    async gatewayCutover() {
      const [row] = rowsOf<Record<string, unknown>>(
        await db.execute(
          sql`SELECT ${isoSql('min(ts)')} AS first_ts FROM ${USAGE_ROWS} WHERE source = 'gateway'`,
        ),
      )
      const first = row?.['first_ts']
      return first === null || first === undefined ? null : String(first)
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
  }
}
