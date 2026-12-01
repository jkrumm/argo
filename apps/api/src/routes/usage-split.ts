import { Elysia } from 'elysia'
import { z } from 'zod'
import { loadRhythm, loadSplit } from '../app/usage-split.js'
import { iuKeyFilter, payerFilter, stringFilter, workspaceFilter } from '../lib/usage-filters.js'
import { RangeEnum, toArray } from '../lib/usage-query.js'
import type { AppDeps } from '../ports/deps.js'

// The usage page's wallet aggregates: the schemas and the route descriptions. The use cases are
// app/usage-split.ts; their reads are in adapters/usage-source.ts.

const MeasuresSchema = {
  cost: z.number(),
  fresh: z.number(),
  cacheRead: z.number(),
  output: z.number(),
  calls: z.number().int(),
}
const PriorSchema = z.object({ cost: z.number(), fresh: z.number() }).nullable()
const WindowSchema = z.object({ from: z.string(), to: z.string() })

// No prefix of its own: mounted inside `createUsageRoutes`, which supplies `/usage`.
export function createUsageSplitRoutes({ usage, clock }: Pick<AppDeps, 'usage' | 'clock'>) {
  const source = { source: usage, clock }
  return new Elysia()
    .get(
      '/split',
      async ({ query }) =>
        loadSplit(source, {
          range: query.range,
          by: query.by,
          lens: query.lens,
          top: query.top,
          filters: {
            workspace: toArray(query.workspace),
            iuKey: toArray(query.iuKey),
            payer: toArray(query.payer),
            project: toArray(query.project),
            subTool: toArray(query.subTool),
          },
        }),
      {
        query: z.object({
          by: z.enum(['project', 'sub_tool', 'model_norm', 'lane']).default('project'),
          range: RangeEnum.default('30d'),
          lens: z.enum(['cost', 'tokens']).default('cost'),
          top: z.coerce.number().int().min(2).max(50).default(12),
          workspace: workspaceFilter,
          iuKey: iuKeyFilter,
          payer: payerFilter,
          project: stringFilter,
          subTool: stringFilter,
        }),
        response: {
          200: z.object({
            window: WindowSchema,
            prior: WindowSchema.nullable(),
            totals: z.array(z.object({ payer: z.string(), ...MeasuresSchema, prior: PriorSchema })),
            rows: z.array(
              z.object({
                key: z.string(),
                ...MeasuresSchema,
                prior: PriorSchema,
                payers: z.array(z.object({ payer: z.string(), ...MeasuresSchema })),
              }),
            ),
          }),
        },
        detail: {
          tags: ['Usage Tracking'],
          summary: 'Usage by project, tool, model or lane, split by payer',
          description:
            'One row per ?by key (project | sub_tool | model_norm | lane; sub_tool is the canonical tool name from usage-tracker (review, lead, worker, reviewer, deep, a subagent type, research, teamchat, agw, interactive, ...); lane is the stored lane — interactive, wave_mother, lead, worker, fan_worker, subagent, hermes, iris, agw_workflow, other — so each Claude Code lane has its list value and fresh tokens split per payer, i.e. per account; empty or NULL reads "(unset)", a model-less model_norm row "(unknown model)") over the rolling ?range window, each with cost (USD; list value for the Max payers), fresh tokens (input + output + cache-write + reasoning), cache-read tokens, output tokens (incl. reasoning), call count, its per-payer split (iu-sub | me-sub | me2-sub | iu-credit | me-credit | me2-credit | iu-api | iu-team-api | me-api | unknown) and `prior` = {cost, fresh} over the equally long window before (null for range=all or when that window predates the data floor). Ranked by ?lens=cost|tokens (tokens = fresh); keys with nothing in the window are dropped; past ?top (default 12) the tail is one trailing "(other)" row; "(unset)" and "(unknown model)" are never folded, so it can follow the top rows out of rank order (up to top + 1 rows). `totals` is per payer over every key, so it is also the headline. Filter by workspace[], iuKey[] (IU API key: personal | athena-team), payer[], project[] (normalized names) and subTool[] (exact tool names, the keys of by=sub_tool, e.g. review | lead | reviewer; the model drill-down of a tool row is by=model_norm with its subTool, the one of a project row is project[]).',
          security: [{ BearerAuth: [] }],
        },
      },
    )
    .get(
      '/rhythm',
      async ({ query }) =>
        loadRhythm(source, {
          range: query.range,
          metric: query.metric,
          tz: query.tz,
          filters: {
            workspace: toArray(query.workspace),
            iuKey: toArray(query.iuKey),
            payer: toArray(query.payer),
            project: toArray(query.project),
          },
        }),
      {
        query: z.object({
          range: RangeEnum.default('30d'),
          metric: z.enum(['cost', 'tokens', 'tokens_cache_read']).default('cost'),
          tz: z.string().max(64).default('Europe/Berlin'),
          workspace: workspaceFilter,
          iuKey: iuKeyFilter,
          payer: payerFilter,
          project: stringFilter,
        }),
        response: {
          200: z.object({
            tz: z.string(),
            window: WindowSchema,
            cells: z.array(
              z.object({ dow: z.number().int(), hour: z.number().int(), value: z.number() }),
            ),
          }),
        },
        detail: {
          tags: ['Usage Tracking'],
          summary: 'Usage by weekday and hour of day',
          description:
            'Sum of ?metric (cost USD | tokens = fresh tokens | tokens_cache_read) per weekday (dow 0 = Monday … 6 = Sunday) and hour of day (0–23) in the IANA time zone ?tz (default Europe/Berlin; an unknown zone reads as UTC, echoed in `tz`) over the rolling ?range window. Always 168 cells, empty ones 0. Filter by payer[], workspace[], iuKey[] and project[].',
          security: [{ BearerAuth: [] }],
        },
      },
    )
}
