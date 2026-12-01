import { Elysia } from 'elysia'
import type { AppDeps } from '../ports/deps.js'
import { createFinanceRoutes } from './finance.js'
import { createModelsRoutes } from './models.js'
import { createPaperRoutes } from './paper.js'

/** The relays to the loopback services on the mini (finance vault, modelpick, the `paper` CLI): no data of their own. */
export function relaysRoutes(deps: Pick<AppDeps, 'finance' | 'modelpick' | 'paper'>) {
  return new Elysia()
    .use(createFinanceRoutes(deps))
    .use(createModelsRoutes(deps))
    .use(createPaperRoutes(deps))
}
