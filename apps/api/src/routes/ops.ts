import { Elysia } from 'elysia'
import type { AppDeps } from '../ports/deps.js'
import { createLineRoutes } from './line.js'
import { createMachinesRoutes } from './machines.js'
import { createUptimeKumaRoutes } from './uptime-kuma.js'

/** The ops group: the Uptime Kuma snapshot, the home line and the machines' metrics. */
export function opsRoutes(deps: AppDeps) {
  return new Elysia()
    .use(createUptimeKumaRoutes(deps))
    .use(createLineRoutes(deps))
    .use(createMachinesRoutes(deps))
}
