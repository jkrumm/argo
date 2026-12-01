import { Elysia } from 'elysia'
import { z } from 'zod'
import { loadDemand } from '../app/usage-demand.js'
import { payerFilter } from '../lib/usage-filters.js'
import { DEMAND_BY, DEMAND_PURPOSES, RangeEnum, toArray } from '../lib/usage-query.js'
import type { AppDeps } from '../ports/deps.js'

// The Demand column of the usage page (spec docs/design/usage-tracking.md v7, D1–D2): the schemas and the
// route description. The use case is app/usage-demand.ts; its reads are in adapters/usage-source.ts.

const PurposeFilter = z
  .union([z.enum(DEMAND_PURPOSES), z.array(z.enum(DEMAND_PURPOSES))])
  .optional()
  .describe('Keep only these purpose buckets')

const ByPurposeSchema = z.object({
  prod: z.number().describe('Cost of rows with purpose prod'),
  eval: z.number().describe('Cost of rows with purpose eval'),
  verify: z.number().describe('Cost of rows with purpose verify'),
  other: z.number().describe('Cost of rows with any other purpose (drift, probes) or none'),
})

const RowSchema = z.object({
  key: z
    .string()
    .describe('The ?by value of this row; "(unset)" / "(unknown)" / "(unknown model)" without one'),
  usd: z
    .number()
    .describe('Cost: cost_usd, else the gateway estimate lane_detail.costEstimatedUsd, else 0'),
  freshTokens: z.number().describe('input + output + cache-write + reasoning tokens'),
  cacheReadTokens: z.number().describe('Tokens re-read from the prompt cache'),
  requests: z.number().int().describe('Rows (one per upstream request for gateway rows)'),
  runs: z
    .number()
    .int()
    .describe(
      'Distinct lane_detail.run_id among the rows; rows without one (agent-workflows media, oc) add none',
    ),
  byPurpose: ByPurposeSchema.describe('Cost per purpose bucket'),
  byPayer: z
    .record(z.string(), z.number())
    .describe(
      'Cost per payer (iu-credit, me-credit, me2-credit, iu-api, …); payers with no cost are absent',
    ),
})

// No prefix of its own: mounted inside `createUsageRoutes`, which supplies `/usage`.
export function createUsageDemandRoutes({ usage, clock }: Pick<AppDeps, 'usage' | 'clock'>) {
  const source = { source: usage, clock }
  return new Elysia().get(
    '/demand',
    async ({ query }) =>
      loadDemand(source, {
        range: query.range,
        by: query.by,
        top: query.top,
        workflow: query.workflow,
        purpose: toArray(query.purpose),
        payer: toArray(query.payer),
      }),
    {
      query: z.object({
        range: RangeEnum.default('7d'),
        by: z.enum(DEMAND_BY).default('workflow'),
        top: z.coerce.number().int().min(2).max(200).default(25),
        workflow: z.string().optional().describe('Keep only rows of this lane_detail.workflow'),
        purpose: PurposeFilter,
        payer: payerFilter,
      }),
      response: {
        200: z.object({
          rows: z
            .array(RowSchema)
            .describe(
              'One row per ?by key, ranked by cost; past ?top the tail is one trailing "(other)" row',
            ),
          totals: z
            .object({
              usd: z.number().describe("Sum of the rows' cost"),
              requests: z.number().int().describe("Sum of the rows' requests"),
            })
            .describe('Over every key, folded or not, so the rows add up to it'),
        }),
      },
      detail: {
        tags: ['Usage Tracking'],
        summary: 'Gateway demand by workflow, step, model, origin, caller or repo',
        description:
          'Who and what draws the inference gateway\'s spend over the rolling ?range window (7d | 30d | 90d | all, default 7d), one row per ?by key (workflow | step | model | origin | caller | repo; default workflow) ranked by cost: `usd` (cost_usd, else the gateway\'s lane_detail.costEstimatedUsd), fresh and cache-read tokens, `requests`, `runs` (distinct lane_detail.run_id), cost `byPurpose` (prod | eval | verify | other; `drift`, probes and an absent purpose are `other`, nothing is assumed prod) and cost `byPayer` (iu-credit | me-credit | me2-credit | iu-api | … the payer of /usage/split). `origin` groups on lane_detail.origin (who asked agw: claude-code, hermes, iris, macwhisper, cli, …; agent-workflows\' own rows read their caller, a gateway row without it is "(unknown)" until agw forwards x-agw-origin); `caller` groups on lane_detail.caller (the door: agw, agw-opencode, oc, hermes, …); `repo` on the project. Reads the gateway\'s rows (source gateway) plus agent-workflows\' own rows (media, tools, and steps written before the gateway existed), never both for one call: an agent-workflows row is left out when a gateway row has the same run, the same model and, when both carry a step, the same step. The Athena team key is never demand. Filters: ?workflow=<name> (use with by=step), purpose[] (prod | eval | verify | other) and payer[]. Past ?top (default 25) the tail is one trailing "(other)" row ("(unset)", "(unknown)" and "(unknown model)" are never folded, so up to top + 1 rows); `totals` sums every key. Use /usage/router for where the requests were sent and what reached IU, /usage/split for Claude Code and every other source by project, tool, model or lane.',
        security: [{ BearerAuth: [] }],
      },
    },
  )
}
