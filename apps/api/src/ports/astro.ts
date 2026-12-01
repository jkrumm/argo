import type { AstroUpstreams, fetchAstroUpstreams } from '../clients/astro-upstreams.js'
import type {
  fetchLightPollution,
  fetchLpTile,
  fetchSkyglow,
  LightPollutionPoint,
  LpTileImage,
  SkyglowResult,
} from '../clients/lorenz-atlas.js'
import type { fetchHorizonProfile, HorizonResult } from '../clients/terrarium-dem.js'
import type { SentenceCompleter } from '../lib/ai-sentence.js'
import type { ResolvedLocation } from '../lib/geocode.js'

/** Open-Meteo (DWD ICON and the global forecast) and 7Timer. Never throws: a dead upstream flips `health`. */
export type WeatherSource = {
  upstreams(input: Parameters<typeof fetchAstroUpstreams>[0]): Promise<AstroUpstreams>
}

/** The Lorenz light-pollution atlas. `null` is "unavailable, or outside its 65°S–75°N coverage". */
export type AtlasSource = {
  lightPollution(
    input: Parameters<typeof fetchLightPollution>[0],
  ): Promise<LightPollutionPoint | null>
  skyglow(input: Parameters<typeof fetchSkyglow>[0]): Promise<SkyglowResult | null>
  tile(input: Parameters<typeof fetchLpTile>[0]): Promise<LpTileImage | null>
}

/** The AWS terrarium DEM. `null` is "unavailable, or the coordinate's own tile is missing". */
export type TerrainSource = {
  horizonProfile(input: Parameters<typeof fetchHorizonProfile>[0]): Promise<HorizonResult | null>
}

/** City name to coordinates and time zone. `null` is "no such city"; an upstream failure throws. */
export type Geocoder = {
  city(name: string): Promise<ResolvedLocation | null>
}

/**
 * What the astro routes ask of the outside world. The ephemeris and the scoring are pure functions and
 * have no port. `complete` writes the one summary sentence about a verdict that is already computed;
 * the verdict itself never comes from it.
 */
export type AstroSources = {
  weather: WeatherSource
  atlas: AtlasSource
  terrain: TerrainSource
  geocoder: Geocoder
  complete: SentenceCompleter
}

/** What `AppDeps` carries for the astro group. */
export type AstroPorts = { astro: AstroSources }
