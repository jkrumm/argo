import { Elysia } from 'elysia'
import { z } from 'zod'
import { sql } from 'drizzle-orm'
import { db } from '../db/index.js'
import {
  RangeEnum,
  GrainEnum,
  MetricEnum,
  TimeseriesGroupByEnum,
  PAYER_EXPR,
  resolveRange,
  utcBucket,
  toArray,
} from '../lib/usage-query.js'
import {
  billingFilter,
  stringFilter,
  workspaceFilter,
  accountFilter,
  iuKeyFilter,
  payerFilter,
  buildFilterSql,
} from '../lib/usage-filters.js'
import type { AppDeps } from '../ports/deps.js'
import { createUsageQuotaRoutes } from './usage-quota.js'
import { createUsagePortalRoutes } from './usage-portal.js'
import { createUsageAnalyticsRoutes } from './usage-analytics.js'
import { createUsageSplitRoutes } from './usage-split.js'
import { createUsagePaceRoutes } from './usage-pace.js'
import { createUsageDemandRoutes } from './usage-demand.js'
import { createUsageRouterRoutes } from './usage-router.js'
import { USAGE_ROWS } from '../lib/usage-source.js'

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

/** Group key the timeseries `top=N` fold sums the tail into. */
const FOLD_KEY = 'other'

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

export function createUsageRoutes(deps: Pick<AppDeps, 'usage' | 'clock' | 'log'>) {
  return new Elysia({ prefix: '/usage' })
    .get(
      '/summary',
      async () => {
        const [bySourceRows, totalRows] = await Promise.all([
          db.execute(sql`
          SELECT source, COUNT(*)::int AS count FROM ${USAGE_ROWS} GROUP BY source
        `),
          db.execute(sql`
          SELECT COUNT(*)::int AS count, MAX(ts)::text AS max_ts FROM ${USAGE_ROWS}
        `),
        ])
        const totalRow = (
          totalRows as unknown as Array<{ count: number; max_ts: string | null }>
        )[0]

        return {
          total: Number(totalRow?.count ?? 0),
          bySource: (bySourceRows as unknown as Array<{ source: string; count: number }>).map(
            (r) => ({ source: r.source, count: Number(r.count) }),
          ),
          maxTs: totalRow?.max_ts ?? null,
        }
      },
      {
        response: {
          200: z.object({
            total: z.number().int(),
            bySource: z.array(z.object({ source: z.string(), count: z.number().int() })),
            maxTs: z.string().nullable(),
          }),
        },
        detail: {
          tags: ['Usage Tracking'],
          summary: 'Usage record summary',
          description:
            'High-level stats read from the `usage` schema: total row count of `usage.records_unique`, breakdown per source, and the newest timestamp.',
          security: [{ BearerAuth: [] }],
        },
      },
    )
    .get(
      '/timeseries',
      async ({ query }) => {
        const range = query.range
        const grain = query.grain
        const metric = query.metric
        const groupBy = query.groupBy
        // Hour grain reads at most 30 days: a 90 d or all-time hourly series is thousands of buckets.
        const { fromIso, toIso } = resolveRange(
          grain === 'hour' && (range === '90d' || range === 'all') ? '30d' : range,
        )

        const interval = sql.raw(`interval '1 ${grain}'`)
        // Day and week buckets are dates (`2026-10-21`); hour buckets are UTC instants (`2026-10-21T14:00:00Z`).
        const bucketType = sql.raw(grain === 'hour' ? 'timestamp' : 'date')
        const bucketText =
          grain === 'hour'
            ? sql.raw(`to_char(b.bucket, 'YYYY-MM-DD"T"HH24":00:00Z"')`)
            : sql.raw('b.bucket::text')
        const filterSql = buildFilterSql({
          sources: toArray(query.sources),
          machines: toArray(query.machines),
          billing: toArray(query.billing),
          workspace: toArray(query.workspace),
          account: toArray(query.account),
          iuKey: toArray(query.iuKey),
          payer: toArray(query.payer),
          project: toArray(query.project),
        })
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

          const defaultsToZero =
            metric !== 'latency_p95' && metric !== 'cache_ratio' && metric !== 'error_rate'
          const buckets = (rows as unknown as Array<{ bucket: string; value: unknown }>).map(
            (r) => ({
              bucket: r.bucket,
              groups: {
                value:
                  r.value !== null && r.value !== undefined
                    ? Number(r.value)
                    : defaultsToZero
                      ? 0
                      : null,
              } as Record<string, number | null>,
            }),
          )

          return { buckets, groupKeys: ['value'] as string[] }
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

        const defaultsToZero =
          metric !== 'latency_p95' && metric !== 'cache_ratio' && metric !== 'error_rate'
        const bucketMap = new Map<string, Map<string, number | null>>()
        const groupKeyTotals = new Map<string, number>()
        const allGroupKeys = new Set<string>()

        for (const r of rows as unknown as Array<{
          bucket: string
          group_key: string | null
          value: unknown
        }>) {
          const bucket = r.bucket
          const groupKey = r.group_key ?? '(unset)'

          if (!bucketMap.has(bucket)) {
            bucketMap.set(bucket, new Map())
          }
          const groups = bucketMap.get(bucket)!

          if (
            (r.group_key === null || r.group_key === undefined) &&
            (r.value === null || r.value === undefined)
          ) {
            continue
          }

          const value =
            r.value !== null && r.value !== undefined ? Number(r.value) : defaultsToZero ? 0 : null
          groups.set(groupKey, value)
          allGroupKeys.add(groupKey)
          groupKeyTotals.set(groupKey, (groupKeyTotals.get(groupKey) ?? 0) + (value ?? 0))
        }

        let sortedGroupKeys = Array.from(allGroupKeys).toSorted(
          (a, b) => (groupKeyTotals.get(b) ?? 0) - (groupKeyTotals.get(a) ?? 0),
        )

        // Server-side fold: keep the top N keys by range total, sum the rest into `other`. Only for
        // additive metrics; a ratio or percentile cannot be summed.
        const top = query.top
        if (top !== undefined && defaultsToZero && sortedGroupKeys.length > top) {
          const kept = new Set(sortedGroupKeys.slice(0, top))
          for (const groups of bucketMap.values()) {
            let rest = 0
            for (const [key, value] of groups) {
              if (kept.has(key)) continue
              rest += value ?? 0
              groups.delete(key)
            }
            groups.set(FOLD_KEY, (groups.get(FOLD_KEY) ?? 0) + rest)
          }
          sortedGroupKeys = [...kept, FOLD_KEY]
        }

        const buckets = Array.from(bucketMap.keys())
          .toSorted()
          .map((bucket) => {
            const groups = bucketMap.get(bucket)!
            const filled: Record<string, number | null> = {}
            for (const gk of sortedGroupKeys) {
              filled[gk] = groups.has(gk) ? groups.get(gk)! : defaultsToZero ? 0 : null
            }
            return { bucket, groups: filled }
          })

        return { buckets, groupKeys: sortedGroupKeys }
      },
      {
        query: z.object({
          range: RangeEnum.default('30d'),
          grain: GrainEnum.default('day'),
          metric: MetricEnum,
          groupBy: TimeseriesGroupByEnum.default('none'),
          top: z.coerce.number().int().min(1).max(50).optional(),
          sources: stringFilter,
          machines: stringFilter,
          billing: billingFilter,
          workspace: workspaceFilter,
          account: accountFilter,
          iuKey: iuKeyFilter,
          payer: payerFilter,
          project: stringFilter,
        }),
        response: {
          200: z.object({
            buckets: z.array(
              z.object({
                bucket: z.string(),
                groups: z.record(z.string(), z.number().nullable()),
              }),
            ),
            groupKeys: z.array(z.string()),
          }),
        },
        detail: {
          tags: ['Usage Tracking'],
          summary: 'Usage timeseries',
          description:
            'Bucketed usage timeseries. ?range=7d|30d|90d|all, ?grain=hour|day|week (hour reads at most 30 d; buckets are UTC instants `YYYY-MM-DDTHH:00:00Z`), ?metric=cost|tokens|tokens_input|tokens_output|tokens_cache_read|tokens_cache_write|errors|error_rate|latency_p95|cache_ratio (tokens excludes cache-read and is kept for old callers; tokens_output includes reasoning), ?groupBy=source|machine|model_norm|sub_tool|project|billing|account|iu_key|payer|outcome|none. Filter via sources[]/machines[]/billing[]/workspace[]/account[]/iuKey[]/payer[]/project[] (iuKey = the IU API key, personal|athena-team; groupBy=iu_key reads "(unset)" for non-IU rows and for an IU row of unknown key; payer = iu-sub|me-sub|me2-sub|iu-credit|me-credit|me2-credit|iu-api|iu-team-api|me-api|unknown, derived from billing + account + iu_key; project = normalized names, a <repo>-wt spelling folds to <repo>). Empty buckets are emitted as 0 (or null for error_rate/latency_p95/cache_ratio where there is no data; error_rate is errors / calls per bucket). NULL group keys bucket as the literal "(unset)". groupKeys is sorted by descending total over the window. ?top=N (additive metrics only) keeps the N largest keys and folds the rest into a trailing "other" key.',
          security: [{ BearerAuth: [] }],
        },
      },
    )
    .use(createUsageQuotaRoutes(deps))
    .use(createUsagePortalRoutes(deps))
    .use(createUsageAnalyticsRoutes(deps))
    .use(createUsageSplitRoutes(deps))
    .use(createUsagePaceRoutes(deps))
    .use(createUsageRouterRoutes(deps))
    .use(createUsageDemandRoutes(deps))
}
