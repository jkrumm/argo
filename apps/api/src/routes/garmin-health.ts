import { Elysia } from 'elysia'
import type { AppDeps } from '../ports/deps.js'
import { createActivitiesRoutes } from './activities.js'
import { createDailyMetricsRoutes } from './daily-metrics.js'
import { createFitnessDirectionRoutes } from './fitness-direction.js'
import { createRecoveryRoutes } from './recovery.js'
import { createSkinfoldLogRoutes } from './skinfold-log.js'
import { createTrainingLoadRoutes } from './training-load.js'
import { createUserProfileRoutes } from './user-profile.js'
import { createWeightLogRoutes } from './weight-log.js'

/** The Garmin Health group (tag `Garmin Health`): Garmin metrics and what is derived from them, weigh-ins, skinfolds and the profile. */
export function healthRoutes(deps: AppDeps) {
  return new Elysia()
    .use(createDailyMetricsRoutes(deps))
    .use(createRecoveryRoutes(deps))
    .use(createTrainingLoadRoutes(deps))
    .use(createFitnessDirectionRoutes(deps))
    .use(createActivitiesRoutes(deps))
    .use(createWeightLogRoutes(deps))
    .use(createSkinfoldLogRoutes(deps))
    .use(createUserProfileRoutes(deps))
}
