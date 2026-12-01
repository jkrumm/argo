import { Elysia } from 'elysia'
import type { AppDeps } from '../ports/deps.js'

/**
 * `/models/*` — a thin relay to the modelpick server through the `ModelPick` port (the adapter is
 * clients/modelpick.ts). The status code and JSON body of the service pass through.
 */

export function createModelsRoutes({ modelpick }: Pick<AppDeps, 'modelpick'>) {
  return new Elysia({ prefix: '/models' }).get('/efficiency', () => modelpick.efficiency(), {
    detail: {
      tags: ['Models'],
      summary: 'Model intelligence, cost and speed per task, with the agw routes',
      description:
        "Which model to use for what, from the modelpick server. `variants` are Artificial Analysis rows (one per model and reasoning effort): `intelligence` is the AA Intelligence Index and `costPerTask` the dollars AA measured to run its index suite once. `tokensPerTaskEst` (cost / output price) and `timePerTaskEstSec` (tokens / speed) are estimates: good for ranking, they read 2-4x high for most models and up to 20x for input-heavy ones. `coding` (per variant, null when Epoch AI has no coding benchmark for that model and effort, absent on an older modelpick) is Epoch AI's coding evidence: a 0-100 `score` (null under two benchmarks) and the `components` it is made of (CC-BY 4.0: credit Epoch AI where shown). `routes` are the agent-workflows routes (`agw routes`) mapped to a variant (`variantSlug`, null with a `reason` when AA has no row) and whether they bill the listed dollars (`metered`) or run on a subscription quota. `capturedAt` is the age of the AA snapshot; `routesError` is set when the route table could not be read. Relayed unchanged from modelpick; 503 when it is down. The data is Artificial Analysis'; keep the `source.attribution` line when displaying it.",
      security: [{ BearerAuth: [] }],
      responses: {
        200: { description: 'The EfficiencyResponse object.' },
        503: { description: '`{ "error": "models service unavailable" }` - modelpick is down.' },
      },
    },
  })
}
