import { Elysia } from 'elysia'
import { z } from 'zod'
import { loadIuBudget, loadIuReconcile } from '../app/usage-iu-budget.js'
import { DEFAULT_IU_KEY, IuKeyEnum } from '../lib/iu-keys.js'
import type { AppDeps } from '../ports/deps.js'

// The cap, can-spend-today and the portal-vs-tracked reconciliation come from IU's own cost report
// (`usage.iu_portal_cost`), never from our price estimate; see app/usage-iu-budget.ts.

// No prefix of its own: mounted inside `createUsageRoutes`, which supplies `/usage`.
export function createUsagePortalRoutes({ usage, clock }: Pick<AppDeps, 'usage' | 'clock'>) {
  const ports = { source: usage, clock }
  return new Elysia()
    .get('/iu-budget', async ({ query }) => loadIuBudget(ports, query.iuKey ?? DEFAULT_IU_KEY), {
      query: z.object({ iuKey: IuKeyEnum.optional() }),
      response: {
        200: z.object({
          iuKey: IuKeyEnum,
          limitUsd: z.number(),
          windowDays: z.number().int(),
          fetchedAt: z.string().nullable(),
          windowFrom: z.string(),
          windowTo: z.string(),
          rolling30Usd: z.number(),
          canSpendTodayUsd: z.number(),
          burn7dUsdPerDay: z.number(),
          projected7dUsd: z.number(),
          daily: z.array(z.object({ day: z.string(), usd: z.number() })),
          history: z
            .array(z.object({ day: z.string(), rollingUsd: z.number() }))
            .describe(
              'The rolling 30-day sum as of each of the last 30 days, oldest first, only where all 30 days of that window are on record (a key with under 30 days of portal data starts at its first day)',
            ),
          dropoffNext7: z.array(
            z.object({ day: z.string(), freesUsd: z.number(), headroomUsd: z.number() }),
          ),
          topModels: z.array(z.object({ label: z.string(), usd: z.number() })),
          underCapOn: z
            .string()
            .nullable()
            .describe(
              'UTC date (YYYY-MM-DD) of the first day the rolling 30-day sum is at or under the cap, projecting every future day at burn7dUsdPerDay; null when already under or never under within 60 days',
            ),
        }),
      },
      detail: {
        tags: ['Usage Tracking'],
        summary: 'IU API cap: rolling 30-day budget',
        description:
          "?iuKey=personal|athena-team (default personal; no `all`: each key has its own independent cap) picks the IU API key; everything below is computed from that key's portal rows only and the key is echoed in `iuKey`. The IU employee cap (limitUsd 500) is a rolling window of windowDays (30): the newest portal day and the 29 days before, as measured by IU's portal. canSpendTodayUsd = limit − the 29 days before the newest day (negative = over). dropoffNext7[i].freesUsd is what leaves the window i+1 days from now; headroomUsd the headroom once it has. burn7dUsdPerDay is the mean of the last 7 portal days; projected7dUsd the rolling total in 7 days at that burn. underCapOn is the first day the rolling sum drops to the cap or below at that burn (null when already under, or not within 60 days). history is the rolling sum as of each past day. fetchedAt is the newest portal fetch (null = no portal data yet; the arithmetic then runs over zero). Reads `usage.iu_portal_cost`. Same numbers as `make budget` in usage-tracker.",
        security: [{ BearerAuth: [] }],
      },
    })
    .get(
      '/iu-reconcile',
      async ({ query }) =>
        loadIuReconcile(ports, { days: query.days, iuKey: query.iuKey ?? DEFAULT_IU_KEY }),
      {
        query: z.object({
          days: z.coerce.number().int().min(1).max(90).default(30),
          iuKey: IuKeyEnum.optional(),
        }),
        response: {
          200: z.object({
            iuKey: IuKeyEnum,
            days: z.array(
              z.object({
                day: z.string(),
                portalUsd: z.number(),
                trackedUsd: z.number(),
                deltaUsd: z.number(),
                ratio: z.number().nullable(),
                flagged: z.boolean(),
                partial: z.boolean(),
              }),
            ),
            models: z.array(
              z.object({ label: z.string(), portalUsd: z.number(), trackedUsd: z.number() }),
            ),
            unpricedRows: z.number().int(),
            windowTotals: z.object({ portalUsd: z.number(), trackedUsd: z.number() }),
          }),
        },
        detail: {
          tags: ['Usage Tracking'],
          summary: 'IU portal vs tracked spend',
          description:
            'For one IU API key (?iuKey=personal|athena-team, default personal, echoed in `iuKey`; no `all`), per UTC day over the last ?days (default 30, ending on the newest portal day, never earlier than the first portal day): portal cost vs our tracked estimate (`SUM(cost_usd) WHERE billing = iu AND iu_key = ?iuKey`). deltaUsd = tracked − portal; flagged when |delta| > max($1, 20 % of portal), the `make budget` rule; the newest day is partial. models joins portal labels with tracked model_norm on their alphanumerics; a model seen on one side keeps its own label. unpricedRows counts IU rows with a NULL cost in the window. With no portal data days is empty. Reads `usage.iu_portal_cost` and the `usage` records.',
          security: [{ BearerAuth: [] }],
        },
      },
    )
}
