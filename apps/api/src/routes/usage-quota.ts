import { Elysia } from 'elysia'
import { z } from 'zod'
import {
  loadLatestQuota,
  loadPickSummary,
  loadPicks,
  loadQuota,
  loadQuotaWindows,
} from '../app/usage-quota.js'
import { ACCOUNT_PATTERN, toArray } from '../lib/usage-query.js'
import type { AppDeps } from '../ports/deps.js'

const HoursSchema = z.coerce.number().int().min(1).max(8760).default(168)

const QuotaPoint = z.object({
  at: z.string().describe('ISO 8601 bucket start (UTC)'),
  fiveHourPct: z.number().nullable(),
  sevenDayPct: z.number().nullable(),
})

// No prefix of its own: mounted inside `createUsageRoutes`, which supplies `/usage`.
export function createUsageQuotaRoutes({ usage, clock }: Pick<AppDeps, 'usage' | 'clock'>) {
  const source = { source: usage, clock }
  return new Elysia()
    .get(
      '/quota',
      async ({ query }) =>
        loadQuota(source, { hours: query.hours, accounts: toArray(query.account) }),
      {
        query: z.object({
          hours: HoursSchema,
          account: z
            .union([z.string().regex(ACCOUNT_PATTERN), z.array(z.string().regex(ACCOUNT_PATTERN))])
            .optional(),
        }),
        response: {
          200: z.object({
            bucketMinutes: z.number().int(),
            series: z.array(z.object({ account: z.string(), points: z.array(QuotaPoint) })),
            resets: z.array(
              z.object({
                account: z.string(),
                window: z.enum(['five_hour', 'seven_day']),
                at: z.string().describe('ISO 8601 reset instant, binned to the bucket width'),
              }),
            ),
          }),
        },
        detail: {
          tags: ['Usage Tracking'],
          summary: 'Claude account quota history',
          description:
            'Per-account 5-hour and weekly quota utilisation (percent, read from `usage.quota_samples`) over the last ?hours=1..8760 (default 168), bucketed taking the last sample in each bucket (15 minutes up to 72 h, 1 hour up to 30 d, 1 day beyond; `bucketMinutes` says which) (several machines sampling one account collapse to the latest). A null percent is a sample without a reading (auth failed), not zero. Buckets without any sample are absent, not zero-filled. `resets` lists window resets that fell inside the range (distinct reset instants reported by the samples, binned to the same bucket width), per account and window. Filter with account[]. Samples stamped in the future are ignored. Series are ordered by account, points by time.',
          security: [{ BearerAuth: [] }],
        },
      },
    )
    .get('/quota-latest', async ({ query }) => loadLatestQuota(usage, toArray(query.account)), {
      query: z.object({
        account: z
          .union([z.string().regex(ACCOUNT_PATTERN), z.array(z.string().regex(ACCOUNT_PATTERN))])
          .optional(),
      }),
      response: {
        200: z.object({
          accounts: z.array(
            z.object({
              account: z.string(),
              sampledAt: z.string().describe('ISO 8601 instant of the sample'),
              fiveHourPct: z.number().nullable(),
              sevenDayPct: z.number().nullable(),
              sevenDayResetsAt: z
                .string()
                .nullable()
                .describe('ISO 8601 instant the weekly window resets'),
              authOk: z.boolean(),
            }),
          ),
        }),
      },
      detail: {
        tags: ['Usage Tracking'],
        summary: 'Latest Claude account quota sample',
        description:
          'The newest quota sample per account, unbucketed (read from `usage.quota_samples`): sampledAt, the 5-hour and weekly percent, the weekly reset instant and whether auth worked (a failed auth carries null percentages, not zero). Several machines sampling one account collapse to the latest. Samples stamped in the future are ignored. Filter with account[]. No samples (or no match) is `{ accounts: [] }`. Ordered by account. The usage page reads it for the weekly meter and its pace tick.',
        security: [{ BearerAuth: [] }],
      },
    })
    .get(
      '/account-picks/summary',
      async ({ query }) => loadPickSummary(source, { hours: query.hours, groupBy: query.groupBy }),
      {
        query: z.object({
          hours: HoursSchema,
          groupBy: z.enum(['picked', 'reason']).default('picked'),
        }),
        response: {
          200: z.object({
            total: z.number().int(),
            bucketHours: z.number().int(),
            lanes: z.array(
              z.object({
                lane: z.string(),
                total: z.number().int(),
                spills: z.number().int(),
                spillRate: z.number(),
              }),
            ),
            counts: z.array(
              z.object({
                lane: z.string(),
                picked: z.string(),
                reason: z.string(),
                count: z.number().int(),
                staleCount: z.number().int(),
              }),
            ),
            pickedKeys: z.array(z.string()),
            series: z.array(
              z.object({
                at: z.string().describe('ISO 8601 bucket start (UTC)'),
                picks: z.record(z.string(), z.number().int()),
              }),
            ),
          }),
        },
        detail: {
          tags: ['Usage Tracking'],
          summary: 'Claude account picker summary',
          description:
            'Picker decisions (from `usage.account_picks`) over the last ?hours=1..8760 (default 168). `counts` is the lane × picked × reason breakdown (staleCount = decisions made on a sample older than 10 minutes). `series` counts picks per bucket (hourly up to 72 h, daily beyond; buckets with no pick are absent) keyed by ?groupBy=picked (default: the account id or `spill`) or reason (home | pace | session | spill | no-eligible-account | …); `pickedKeys` is every key seen, sorted. `lanes` is per lane: total picks, spills (picked or reason = `spill`) and spillRate = spills / total. `picked` is opaque: an account id or `spill`.',
          security: [{ BearerAuth: [] }],
        },
      },
    )
    .get('/account-picks', async ({ query }) => loadPicks(source, { hours: query.hours }), {
      query: z.object({ hours: z.coerce.number().int().min(1).max(504).default(168) }),
      response: {
        200: z.object({
          picks: z.array(
            z.object({
              ts: z.string().describe('ISO 8601'),
              lane: z.string(),
              picked: z.string(),
              reason: z.string(),
              stale: z.boolean(),
              snapshot: z.record(
                z.string(),
                z.object({ s: z.number().nullable(), w: z.number().nullable() }),
              ),
            }),
          ),
        }),
      },
      detail: {
        tags: ['Usage Tracking'],
        summary: 'Claude account picker decisions',
        description:
          'Every picker decision (from `usage.account_picks`) over the last ?hours=1..504 (21 days, default 168), oldest first: lane, picked (an account id or `spill`), reason, stale (made on a sample older than 10 minutes) and the snapshot the picker saw, per account `{s, w}` = 5-hour and weekly percent used (null when unknown). For aggregates use /usage/account-picks/summary.',
        security: [{ BearerAuth: [] }],
      },
    })
    .get(
      '/routing/windows',
      async ({ query }) => loadQuotaWindows(source, { hours: query.hours }),
      {
        query: z.object({ hours: z.coerce.number().int().min(1).max(2160).default(504) }),
        response: {
          200: z.object({
            windows: z.array(
              z.object({
                account: z.string(),
                window: z.enum(['five_hour', 'seven_day']),
                resetAt: z.string().describe('ISO 8601 reset instant (minute)'),
                pctAtReset: z.number().nullable(),
                unusedPct: z.number().nullable(),
                lastSampleAt: z.string().nullable(),
                firstPickAt: z.string().nullable(),
                minutesToFirstPick: z.number().nullable(),
              }),
            ),
            summary: z.array(
              z.object({
                account: z.string(),
                window: z.enum(['five_hour', 'seven_day']),
                resets: z.number().int(),
                medianUnusedPct: z.number().nullable(),
                meanUnusedPct: z.number().nullable(),
                medianMinutesToFirstPick: z.number().nullable(),
                neverPickedAfter: z.number().int(),
              }),
            ),
          }),
        },
        detail: {
          tags: ['Usage Tracking'],
          summary: 'Claude quota windows: unused capacity and pick-back time',
          description:
            'One row per account and quota window (from `usage.quota_samples` and `usage.account_picks`) (five_hour | seven_day) that reset in the last ?hours=1..2160 (default 504 = 21 d): pctAtReset is the percent used in the last sample before the reset (lastSampleAt says how old it was), unusedPct = 100 − pctAtReset (capacity that expired unused). For five_hour windows, firstPickAt / minutesToFirstPick is the first picker decision for that account at or after the reset and before the account’s next 5 h reset (null: not picked in that span), so one pick never counts for two windows. `summary` aggregates per account and window: resets, median/mean unused percent, median minutes to the first pick, and five-hour resets never picked after. A window only appears once a sample reported its reset instant.',
          security: [{ BearerAuth: [] }],
        },
      },
    )
}
