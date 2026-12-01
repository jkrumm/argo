import { Elysia } from 'elysia'
import { z } from 'zod'
import { loadFlow } from '../app/usage-analytics.js'
import {
  accountFilter,
  billingFilter,
  iuKeyFilter,
  payerFilter,
  stringFilter,
  workspaceFilter,
} from '../lib/usage-filters.js'
import { RangeEnum, toArray } from '../lib/usage-query.js'
import type { AppDeps } from '../ports/deps.js'

// Aggregates the usage page reads instead of pulling rows: the schema and the route description of `flow`.
// The use case is app/usage-analytics.ts; its reads are in adapters/usage-source.ts.

const MAX_FLOW_ROWS = 200

const FlowRowSchema = z.object({
  source: z.string(),
  subTool: z.string(),
  model: z.string(),
  cost: z.number(),
  input: z.number(),
  output: z.number(),
  cacheRead: z.number(),
  cacheWrite: z.number(),
  reasoning: z.number(),
  calls: z.number().int(),
})

// No prefix of its own: mounted inside `createUsageRoutes`, which supplies `/usage`.
export function createUsageAnalyticsRoutes({ usage, clock }: Pick<AppDeps, 'usage' | 'clock'>) {
  const source = { source: usage, clock }
  return new Elysia().get(
    '/flow',
    async ({ query }) =>
      loadFlow(source, {
        range: query.range,
        lens: query.lens,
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
      }),
    {
      query: z.object({
        range: RangeEnum.default('30d'),
        lens: z.enum(['cost', 'tokens']).default('cost'),
        top: z.coerce.number().int().min(2).max(MAX_FLOW_ROWS).default(MAX_FLOW_ROWS),
        sources: stringFilter,
        machines: stringFilter,
        billing: billingFilter,
        workspace: workspaceFilter,
        account: accountFilter,
        iuKey: iuKeyFilter,
        payer: payerFilter,
        project: stringFilter,
      }),
      response: { 200: z.object({ total: z.number(), rows: z.array(FlowRowSchema) }) },
      detail: {
        tags: ['Usage Tracking'],
        summary: 'Usage by tool and model',
        description:
          'One row per (source, sub_tool, model_norm) with cost, the four token classes (input is fresh uncached input, output excludes reasoning, cache-read and cache-write are separate) and call count. ?lens=cost|tokens picks the ranking and `total`: dollars, or all token classes including cache-read. At most ?top rows (default 200): the tail is summed into one trailing row named "other" so the rows still add up to the total. A NULL sub_tool reads "(unset)", a NULL model "(unknown model)". Filters as /usage/timeseries (incl. iuKey[]).',
        security: [{ BearerAuth: [] }],
      },
    },
  )
}
