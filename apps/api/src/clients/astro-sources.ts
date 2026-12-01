import type { Config } from '../env.js'
import { aiComplete } from '../lib/ai-complete.js'
import { geocodeCity } from '../lib/geocode.js'
import type { AstroSources } from '../ports/astro.js'
import { fetchAstroUpstreams } from './astro-upstreams.js'
import { fetchLightPollution, fetchLpTile, fetchSkyglow } from './lorenz-atlas.js'
import { fetchHorizonProfile } from './terrarium-dem.js'

/** The real adapters of the astro ports: the upstream clients, with their settings read from `config`. */
export function createAstroSources(config: Config): AstroSources {
  return {
    weather: {
      upstreams: (input) =>
        fetchAstroUpstreams(input, { selfHostedWeatherOrbUrl: config.WEATHERORB_SELFHOSTED_URL }),
    },
    atlas: {
      lightPollution: (input) => fetchLightPollution(input),
      skyglow: (input) => fetchSkyglow(input),
      tile: (input) => fetchLpTile(input),
    },
    terrain: { horizonProfile: (input) => fetchHorizonProfile(input) },
    geocoder: { city: geocodeCity },
    complete: (prompt, opts) =>
      aiComplete(prompt, {
        ...opts,
        deps: {
          deepseekBaseURL: config.DEEPSEEK_BASE_URL,
          deepseekApiKey: config.DEEPSEEK_API_KEY,
          deepseekModel: config.DEEPSEEK_MODEL,
          deepseekReasoningEffort: config.DEEPSEEK_REASONING_EFFORT,
        },
      }),
  }
}
