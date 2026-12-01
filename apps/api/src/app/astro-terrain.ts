import {
  horizonTileCount,
  MAX_HORIZON_TILES,
  type HorizonResult,
} from '../clients/terrarium-dem.js'
import { annualVisibility, type AnnualVisibility } from '../lib/astro-visibility.js'
import { ASTRO_SITES, findSite } from '../lib/astro-sites.js'
import { HORIZON_DEM_ZOOM, HORIZON_RANGE_M } from '../lib/terrain-horizon.js'
import type { TerrainSource } from '../ports/astro.js'
import { fail, ok, type Outcome } from './astro-outcome.js'
import { hasIncompleteCoordinatePair } from './astro-places.js'

export type VisibilityQuery = {
  site?: string | undefined
  lat?: number | undefined
  lon?: number | undefined
  year?: number | undefined
  horizon?: 'site' | 'measure' | 'none' | undefined
}

export type Visibility = {
  lat: number
  lon: number
  siteId: string | null
  horizonSource: 'site' | 'measured' | 'none'
  horizonComplete: boolean | undefined
  result: AnnualVisibility
}

/** The terrain skyline of an arbitrary coordinate. */
export async function horizonAt(
  terrain: TerrainSource,
  where: { lat: number; lon: number },
): Promise<Outcome<HorizonResult, 'invalid' | 'unavailable'>> {
  /*
   * Guard BEFORE the client, because the cost is in the enumeration, not
   * the fetch: the march's box grows as 1/cos(lat)², so a coordinate a
   * fraction of a degree from the pole names over a hundred million DEM
   * tiles. 422 rather than 502 — the coordinate is the problem, not the
   * upstream, and no retry will ever help.
   */
  const tiles = horizonTileCount({ lat: where.lat, lon: where.lon })
  if (tiles > MAX_HORIZON_TILES) {
    return fail(
      'invalid',
      `Too close to the pole for a ${HORIZON_RANGE_M / 1000} km march at zoom ${HORIZON_DEM_ZOOM}: ` +
        `this coordinate needs ${tiles} DEM tiles against a ceiling of ${MAX_HORIZON_TILES}.`,
    )
  }

  const result = await terrain.horizonProfile({ lat: where.lat, lon: where.lon })
  if (!result) {
    return fail(
      'unavailable',
      'Terrarium DEM unavailable, or the coordinate’s own tile could not be read.',
    )
  }
  return ok(result)
}

/** The annual visibility budget of a site or a coordinate, under the skyline the query asks for. */
export async function visibilityAt(
  terrain: TerrainSource,
  query: VisibilityQuery,
  now: Date,
): Promise<Outcome<Visibility>> {
  let lat: number
  let lon: number
  let siteId: string | null
  let horizonSource: 'site' | 'measured' | 'none'
  let horizonDeg: readonly number[] | undefined
  let horizonComplete: boolean | undefined

  if (query.site) {
    const found = findSite(query.site)
    if (!found) return fail('not-found', `Unknown site "${query.site}". See GET /astro/sites.`)
    lat = found.lat
    lon = found.lon
    siteId = found.id
    horizonSource = 'site'
    horizonDeg = found.horizonDeg
  } else {
    if (hasIncompleteCoordinatePair(query)) {
      return fail('invalid', 'lat and lon must be provided together.')
    }
    if (query.lat === undefined || query.lon === undefined) {
      return fail('invalid', 'Provide either site, or lat and lon.')
    }
    lat = query.lat
    lon = query.lon
    siteId = null

    const mode = query.horizon ?? 'site'
    if (mode === 'none') {
      horizonSource = 'none'
    } else if (mode === 'site') {
      // EXACT match only — see the description. Falling back to
      // `nearestSite` here would silently hand a scouted valley a
      // distant summit's mountains.
      const exact = ASTRO_SITES.find((candidate) => candidate.lat === lat && candidate.lon === lon)
      if (exact) {
        horizonSource = 'site'
        horizonDeg = exact.horizonDeg
        siteId = exact.id
      } else {
        horizonSource = 'none'
      }
    } else {
      const measured = await terrain.horizonProfile({ lat, lon })
      if (!measured) {
        return fail(
          'unavailable',
          'Terrarium DEM unavailable, or the coordinate’s own tile could not be read.',
        )
      }
      horizonSource = 'measured'
      horizonComplete = measured.complete
      horizonDeg = measured.profile.points.map((point) => point.altitudeDeg)
    }
  }

  const year = query.year ?? now.getUTCFullYear()
  const result = annualVisibility({ observer: { lat, lon }, year, horizonDeg })
  return ok({ lat, lon, siteId, horizonSource, horizonComplete, result })
}
