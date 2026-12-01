import { Elysia } from 'elysia'
import { z } from 'zod'
import { GymStateSchema, readGym, replaceGym } from '../app/strength/gym.js'
import type { AppDeps } from '../ports/deps.js'

// `state: null` is the un-seeded case, not an error — the first client to load
// writes its own profile up. Kept explicit rather than auto-seeding a default
// here, so the seed lives in exactly one place (the dashboard).
const ResponseSchema = z.object({
  state: GymStateSchema.nullable(),
  updated_at: z.string().nullable(),
})

export function createGymRoutes(deps: Pick<AppDeps, 'gym' | 'clock'>) {
  return new Elysia({ prefix: '/gym' })
    .get('', () => readGym(deps), {
      response: ResponseSchema,
      detail: {
        tags: ['Strength'],
        summary: 'Get gym equipment config',
        description:
          'Returns the single-row gym equipment config: the list of gym profiles (bars with their weights, the plate rack, and the per-exercise loading mode) plus the active profile id. Drives the strength tracker\'s plate calculator, so it is the answer to "what does the bar weigh" — logged sets always store the absolute total including the bar, so changing a bar here never rewrites history. `state` is null until a client seeds it via PUT /gym; treat that as "not configured yet", not an error.',
        security: [{ BearerAuth: [] }],
      },
    })
    .put('', ({ body }) => replaceGym(deps, body, deps.clock()), {
      body: GymStateSchema,
      response: ResponseSchema,
      detail: {
        tags: ['Strength'],
        summary: 'Replace gym equipment config',
        description:
          'Whole-state replace of the gym equipment config — send the full { activeId, profiles } object, not a patch; there is no partial update. Every bar needs a positive weight_kg and plate counts are totals owned, not per side. Returns the stored state with its updated_at. Read it back with GET /gym.',
        security: [{ BearerAuth: [] }],
      },
    })
}
