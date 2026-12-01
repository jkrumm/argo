import { Elysia } from 'elysia'
import type { AppDeps } from '../ports/deps.js'
import { createCalendarRoutes } from './calendar.js'
import { createM365Routes } from './m365.js'
import { createTicktickRoutes } from './ticktick.js'

type ProductivityDeps = Pick<AppDeps, 'ticktick' | 'googleCalendar' | 'm365' | 'm365Labels'>

/**
 * TickTick, Google Calendar and M365: the routes behind the bearer guard. The Google consent routes are
 * public and mount above the guard (`createOauthRoutes`, see createApp).
 */
export function productivityRoutes(deps: ProductivityDeps) {
  return new Elysia()
    .use(createTicktickRoutes(deps))
    .use(createCalendarRoutes(deps))
    .use(createM365Routes(deps))
}
