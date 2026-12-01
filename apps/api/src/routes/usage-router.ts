import { Elysia } from 'elysia'
import { z } from 'zod'
import { IU_CAUSES, loadRouter } from '../app/usage-router.js'
import { RangeEnum } from '../lib/usage-query.js'
import type { AppDeps } from '../ports/deps.js'

// The Router column of the usage page (spec docs/design/usage-tracking.md v7, R1–R3): the schemas and the
// route description. The use case is app/usage-router.ts; its reads are in adapters/usage-source.ts.

const PickSchema = z.object({
  day: z.string().describe('UTC date, YYYY-MM-DD'),
  target: z
    .string()
    .describe(
      'Where the gateway sent the request: a credit pool id (iu | me | me2), iu-api (the IU passthrough) or refused',
    ),
  reason: z
    .string()
    .describe(
      "The gateway's reason: bound, soonest-expiry, claude-code, forced, no-pool, drained-retry, eval-reserve, eval-forced, eval-claude-code, …",
    ),
  n: z
    .number()
    .int()
    .describe('Picks of this day, target and reason; a drained retry writes two picks'),
})

const IuSchema = z.object({
  day: z.string().describe('UTC date, YYYY-MM-DD'),
  cause: z
    .enum(IU_CAUSES)
    .describe('Why the request was on the IU key; see the route description for the rule'),
  usd: z
    .number()
    .describe('Cost: cost_usd, else the gateway estimate lane_detail.costEstimatedUsd, else 0'),
  requests: z.number().int().describe('Gateway rows of this day and cause'),
})

const CacheSchema = z.object({
  caller: z
    .string()
    .describe(
      'lane_detail.caller of the gateway row (agw, agw-opencode, hermes, oc, modelpick, …); "(unset)" without one',
    ),
  target: z
    .string()
    .describe(
      'The credit pool that paid (iu | me | me2) or iu-api for rows billed to the IU key; unknown without either',
    ),
  requests: z.number().int().describe('Gateway rows of this caller and target'),
  hitRate: z
    .number()
    .nullable()
    .describe(
      'cache-read ÷ (fresh input + cache-read + cache-write), 0–1; null when the group has no input tokens',
    ),
})

// No prefix of its own: mounted inside `createUsageRoutes`, which supplies `/usage`.
export function createUsageRouterRoutes({
  usage,
  clock,
  log,
}: Pick<AppDeps, 'usage' | 'clock' | 'log'>) {
  const source = { source: usage, clock, log }
  return new Elysia().get(
    '/router',
    async ({ query }) => loadRouter(source, { range: query.range }),
    {
      query: z.object({ range: RangeEnum.default('7d') }),
      response: {
        200: z.object({
          picks: z
            .array(PickSchema)
            .describe(
              "The gateway's routing decisions per UTC day, target and reason; empty when usage.gateway_picks is missing",
            ),
          iu: z
            .array(IuSchema)
            .describe('What the gateway sent to the IU key per UTC day and cause'),
          cache: z
            .array(CacheSchema)
            .describe('Prompt-cache hit rate per caller and target, ranked by requests'),
          picksAvailable: z
            .boolean()
            .describe(
              'true when usage.gateway_picks is readable; false = picks is empty and the iu causes are unverified (every Claude row on IU reads credit-fallback because its pick cannot be read)',
            ),
          routeFallbackMeasured: z
            .boolean()
            .describe(
              'true once any gateway row in the store carries lane_detail.routeFallback (the key present, even null); false = the route-fallback cause reads 0 because it is not measured yet',
            ),
          lastRequestAt: z
            .string()
            .nullable()
            .describe(
              'ISO 8601 time of the newest gateway row, whatever the range (Athena included: it is the pipeline heartbeat, not a total); null when there is none. The input to the stale state: last row older than 30 min',
            ),
        }),
      },
      detail: {
        tags: ['Usage Tracking'],
        summary: 'Inference gateway router: picks, IU spend by cause, cache hit',
        description:
          "The Router column of the usage page over the rolling ?range window (7d | 30d | 90d | all, default 7d). `picks`: usage.gateway_picks counted per UTC day, target (a credit pool id iu | me | me2, `iu-api` for the IU passthrough, or `refused`) and reason; a drained retry writes two picks. `iu`: the gateway rows billed to the IU key (billing iu, i.e. an api_key row with a key; the Athena team key never counts) per UTC day and cause, with cost (cost_usd, else the gateway's lane_detail.costEstimatedUsd) and request count; its total equals the gateway's IU-key rows over the range. Cause rule, in order: a row with lane_detail.routeFallback is `route-fallback` (a GPT call that replaced a refused Claude call); a model that is not a Claude model (decided from the model name, the row has no request path) is `design`, or `eval` when lane_detail.purpose is eval; a Claude model takes its pick's reason (matched by request_id = the row's source_id): `claude-code` and `forced` as they are, `no-pool`, `drained-retry` and anything else `credit-fallback` (an `eval-` prefix reads like the plain reason). `cache`: per lane_detail.caller and target (the paying pool, or iu-api) the gateway request count and `hitRate` = cache-read ÷ (fresh input + cache-read + cache-write), null without input. `routeFallbackMeasured` is true once any gateway row carries the routeFallback key; until then `route-fallback` reads 0 because it is not measured, not because it did not happen. `picksAvailable` is true when usage.gateway_picks is readable; while false, `picks` is empty and the `iu` causes are unverified (every Claude row on IU reads `credit-fallback`). Use /usage/demand for who asked and what they spent, /usage/pace for the pool balances and /usage/account-picks for the Claude Max account picker, a different router. `lastRequestAt` is the newest gateway row (any range, null when none), the input to the page's stale state (\"last row older than 30 min\").",
        security: [{ BearerAuth: [] }],
      },
    },
  )
}
