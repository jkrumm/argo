import { Elysia } from 'elysia'
import { z } from 'zod'
import { loadPace } from '../app/usage-pace.js'
import type { AppDeps } from '../ports/deps.js'

// GET /usage/pace: will the Claude API credit be spent before it expires? Spec:
// docs/design/usage-tracking.md §Pace model and §Endpoints. The reads and the verdict are in
// app/usage-pace.ts; the arithmetic is pure (`lib/usage-pace.ts`).

const Iso = (what: string) => z.string().describe(`ISO 8601 instant: ${what}`)

const PoolSchema = z.object({
  account: z
    .string()
    .describe('Claude account id of the pool: iu | me | me2 (or another with a cycle row)'),
  enabled: z
    .boolean()
    .describe(
      'true = a running cycle (start ≤ now < end, or the end unknown). false = not enabled: no cycle row, or the newest one already ended and awaits its reconcile; such a pool draws nothing and has no balance',
    ),
  note: z
    .string()
    .nullable()
    .describe(
      "'not enabled' | 'awaiting reconcile' | 'cycle unknown'; null for a running cycle with an end",
    ),
  grantUsd: z
    .number()
    .describe(
      'Credit granted per cycle: the cycle row’s grant_usd, else the registry figure (iu 200, me 100, me2 100)',
    ),
  cycle: z.object({
    start: Iso('the cycle start; for status none (no cycle row) the instant of the request'),
    end: z
      .string()
      .nullable()
      .describe(
        'ISO 8601 cycle end (the next cycle’s start); null while the billing day is unknown or there is no cycle',
      ),
    status: z
      .enum(['open', 'unknown-end', 'awaiting-reconcile', 'none'])
      .describe(
        'open = running with an end; unknown-end = running, billing day unknown (no projection); awaiting-reconcile = newest unclosed cycle already ended; none = no cycle row',
      ),
  }),
  spentUsd: z
    .number()
    .describe(
      'Σ over the cycle’s UTC days of max(metered_day, reported_day); 0 for a pool that is not enabled',
    ),
  meteredUsd: z
    .number()
    .describe(
      'Σ gateway spend we metered (cost_usd, else lane_detail.costEstimatedUsd) since the cycle start',
    ),
  reportedUsd: z
    .number()
    .nullable()
    .describe(
      'Σ provider-reported spend (usage.platform_cost) since the cycle start; null when the pool has no report',
    ),
  outsideUsd: z
    .number()
    .describe(
      'What the report holds on days the gateway carried nothing (spend made outside the gateway)',
    ),
  reportedAt: z
    .string()
    .nullable()
    .describe(
      'ISO 8601 newest refresh of the pool’s platform_cost rows (lags by hours); null without a report',
    ),
  leftUsd: z.number().nullable().describe('grant − spent; null unless the pool is enabled'),
  daysLeft: z
    .number()
    .nullable()
    .describe(
      'Fractional days from now to the cycle end; null when the end is unknown or the pool is not enabled',
    ),
  requiredUsdPerDay: z
    .number()
    .nullable()
    .describe(
      'left ÷ days left, the even pace that spends the credit exactly at expiry; null without days left',
    ),
  evalReserveUsd: z
    .number()
    .nullable()
    .describe(
      'What production keeps: grant × days left ÷ cycle days (the gateway’s formula; the whole grant while the cycle is unknown); null when not enabled',
    ),
  evalAvailableUsd: z
    .number()
    .nullable()
    .describe(
      'max(0, left − $2 gateway headroom − eval reserve): what evals may still draw; null when not enabled',
    ),
  projection: z.object({
    drawsFrom: z
      .string()
      .nullable()
      .describe(
        'ISO 8601 instant the waterfall starts drawing on this pool; null when it is never reached or nothing is drawn',
      ),
    dryAt: z
      .string()
      .nullable()
      .describe(
        'ISO 8601 instant the pool runs dry at the production rate; null when it expires with credit left',
      ),
    unspentAtEndUsd: z
      .number()
      .nullable()
      .describe(
        'Credit left at expiry; 0 when it runs dry first; null when the pool has no projection',
      ),
  }),
  days: z
    .array(
      z.object({
        day: z.string().describe('UTC date, YYYY-MM-DD'),
        meteredUsd: z.number().describe('Gateway spend metered that day'),
        reportedUsd: z
          .number()
          .nullable()
          .describe('Provider-reported spend that day; null without a figure'),
        leftUsd: z
          .number()
          .describe('Credit left at the end of that day: grant − Σ max(metered, reported) so far'),
      }),
    )
    .describe(
      'The burn-down: one entry per UTC day of the cycle so far, oldest first; empty when not enabled',
    ),
  previous: z
    .object({
      start: z.string().describe('ISO 8601'),
      end: z.string().describe('ISO 8601'),
      grantUsd: z.number(),
      reconciledUsd: z
        .number()
        .nullable()
        .describe('Spend usage-tracker reconciled at close; null before it'),
      unspentUsd: z
        .number()
        .nullable()
        .describe('Credit that expired unspent; null before the reconcile'),
    })
    .nullable()
    .describe('The pool’s newest closed cycle; null when there is none'),
})

const PaceSchema = z.object({
  asOf: Iso('the instant the figures were read'),
  cutover: Iso(
    'the first gateway row, where the rate window is clipped; asOf while the gateway has written nothing',
  ),
  verdict: z
    .enum(['on-pace', 'under', 'over', 'no-pool'])
    .describe(
      'over = the last pool runs dry before the soonest renewal; under = a pool expires with more than max($5, 5 % of grant) unspent; on-pace otherwise; no-pool = none enabled',
    ),
  thin: z.boolean().describe('true when the rate window is under 24 h'),
  rate: z.object({
    productionUsdPerDay: z
      .number()
      .describe(
        'R: credit-eligible Claude demand (purpose ≠ eval, on a pool or on IU by fallback) per day over the window',
      ),
    evalUsdPerDay: z.number().describe('E: the same over purpose = eval'),
    windowHours: z.number().describe('Last 7 × 24 h clipped to the first gateway row'),
  }),
  pools: z.array(PoolSchema).describe('iu, me, me2 first, then any other account with a cycle row'),
  spill: z
    .object({
      from: Iso('the last pool’s dry instant'),
      until: Iso('the soonest renewal: the earliest current-cycle end among the enabled pools'),
      days: z.number(),
      claudeListUsd: z.number().describe('R × days: Claude work at list price, never IU cost'),
    })
    .nullable()
    .describe(
      'The stretch from the last pool running dry to the soonest renewal; null when nothing spills',
    ),
  claudeOnIuUsd: z
    .number()
    .describe(
      'List-price cost since the cutover of Claude work that reached IU: picks claude-code / no-pool / drained-retry plus lane_detail.routeFallback rows',
    ),
  personalKey: z.object({
    rolling30Usd: z.number(),
    capUsd: z.number(),
    state: z
      .enum(['ok', 'warn', 'over'])
      .describe('ok < 80 % of the cap, warn ≥ 80 %, over > 100 %'),
    underCapOn: z
      .string()
      .nullable()
      .describe(
        'UTC date the rolling 30-day sum drops to the cap at the last 7 days’ mean; null when already under or not within 60 days',
      ),
    fetchedAt: z
      .string()
      .nullable()
      .describe('ISO 8601 newest portal fetch; null = no portal data'),
  }),
})

// No prefix of its own: mounted inside `createUsageRoutes`, which supplies `/usage`.
export function createUsagePaceRoutes({
  usage,
  clock,
  log,
}: Pick<AppDeps, 'usage' | 'clock' | 'log'>) {
  return new Elysia().get('/pace', async () => loadPace({ source: usage, clock, log }), {
    response: { 200: PaceSchema },
    detail: {
      tags: ['Usage Tracking'],
      summary: 'Credit pace: will the Claude API credit be spent before it expires',
      description:
        'The verdict band of the usage page, as state (no range): per credit pool (iu, me, me2) the grant, spent (Σ per UTC day of max(our meter, the provider report)), credit left, days left, the even pace that spends it exactly at expiry, the eval reserve, a burn-down (days) and the previous cycle; the production rate R (last 7 days, credit-eligible Claude demand, evals excluded and shown as evalUsdPerDay); the waterfall of pools drained in cycle-end order (projection per pool); the spill onto IU from the last pool running dry to the soonest renewal, in Claude list dollars; the verdict (over | under | on-pace | no-pool) and `thin` when R rests on under 24 h; Claude work that reached IU since the cutover; and the IU personal key cap with the day it falls under. A pool without a running cycle is listed with enabled false. Reads usage.credit_cycles, usage.platform_cost, usage.gateway_picks and the gateway rows; any missing table degrades to the empty shape. For the router behind the spill use /usage/router; for the IU cap in full /usage/iu-budget.',
      security: [{ BearerAuth: [] }],
    },
  })
}
