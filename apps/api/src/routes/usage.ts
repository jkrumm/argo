import { Elysia } from 'elysia'
import { z } from 'zod'
import { loadSummary, loadTimeseries } from '../app/usage-timeseries.js'
import {
  RangeEnum,
  GrainEnum,
  MetricEnum,
  TimeseriesGroupByEnum,
  toArray,
} from '../lib/usage-query.js'
import {
  billingFilter,
  stringFilter,
  workspaceFilter,
  accountFilter,
  iuKeyFilter,
  payerFilter,
} from '../lib/usage-filters.js'
import type { AppDeps } from '../ports/deps.js'
import { createUsageQuotaRoutes } from './usage-quota.js'
import { createUsagePortalRoutes } from './usage-portal.js'
import { createUsageAnalyticsRoutes } from './usage-analytics.js'
import { createUsageSplitRoutes } from './usage-split.js'
import { createUsagePaceRoutes } from './usage-pace.js'
import { createUsageDemandRoutes } from './usage-demand.js'
import { createUsageRouterRoutes } from './usage-router.js'

export function createUsageRoutes(deps: Pick<AppDeps, 'usage' | 'clock' | 'log'>) {
  return new Elysia({ prefix: '/usage' })
    .get('/summary', async () => loadSummary(deps.usage), {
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
    })
    .get(
      '/timeseries',
      async ({ query }) =>
        loadTimeseries(
          { source: deps.usage, clock: deps.clock },
          {
            range: query.range,
            grain: query.grain,
            metric: query.metric,
            groupBy: query.groupBy,
            top: query.top,
            filters: {
              sources: toArray(query.sources),
              machines: toArray(query.machines),
              billing: toArray(query.billing),
              workspace: toArray(query.workspace),
              account: toArray(query.account),
              iuKey: toArray(query.iuKey),
              payer: toArray(query.payer),
              project: toArray(query.project),
            },
          },
        ),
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
