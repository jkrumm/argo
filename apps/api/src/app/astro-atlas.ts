import { formatLocalDate } from '../lib/astro-night.js'
import type { LorenzYear } from '../lib/lorenz-decode.js'
import { LP_TILE_MAX_ZOOM, LP_TILE_MIN_ZOOM } from '../lib/lp-tile.js'
import { round1 } from '../lib/rounding.js'
import type { AtlasSource } from '../ports/astro.js'
import { fail, ok, type Outcome } from './astro-outcome.js'
import {
  hasIncompleteCoordinatePair,
  resolveAtlasPlace,
  resolveCorePeak,
  type AtlasPlace,
} from './astro-places.js'
import type { LightPollutionPoint, LpTileImage, SkyglowResult } from '../clients/lorenz-atlas.js'

export type PointQuery = {
  site?: string | undefined
  lat?: number | undefined
  lon?: number | undefined
  year?: LorenzYear | undefined
}

export type SkyglowQuery = PointQuery & { date?: string | undefined }

const ATLAS_UNAVAILABLE =
  'Light Pollution Atlas unavailable, or the coordinate is outside its 65°S–75°N coverage.'

/** Zenith brightness for a site, a coordinate or the default site. */
export async function lightPollutionAt(
  atlas: AtlasSource,
  query: PointQuery,
): Promise<Outcome<{ point: LightPollutionPoint; siteId: string | null }>> {
  if (hasIncompleteCoordinatePair(query)) {
    return fail('invalid', 'lat and lon must be provided together.')
  }
  const place = resolveAtlasPlace(query)
  if (!place) return fail('not-found', `Unknown site "${query.site}". See GET /astro/sites.`)

  const point = await atlas.lightPollution({ lat: place.lat, lon: place.lon, year: query.year })
  if (!point) return fail('unavailable', ATLAS_UNAVAILABLE)
  return ok({ point, siteId: place.siteId })
}

/** The skyglow rose and the sky brightness where the galactic core peaks on a night. */
export async function skyglowAt(
  atlas: AtlasSource,
  query: SkyglowQuery,
  now: Date,
): Promise<Outcome<{ result: SkyglowResult; place: AtlasPlace; coreTime: Date }>> {
  if (hasIncompleteCoordinatePair(query)) {
    return fail('invalid', 'lat and lon must be provided together.')
  }
  const place = resolveAtlasPlace(query)
  if (!place) return fail('not-found', `Unknown site "${query.site}". See GET /astro/sites.`)

  const date = query.date ?? formatLocalDate(now, place.timeZone)
  const peak = resolveCorePeak({
    observer: { lat: place.lat, lon: place.lon },
    timeZone: place.timeZone,
    date,
  })

  // The core's declination is −29°, so it never clears the horizon above
  // ~61°N — and the scattering kernel is only defined above it. Answering
  // anyway would report a confident dome penalty for a direction that is
  // under the ground; name the number instead.
  if (peak.altitudeDeg <= 0) {
    return fail(
      'invalid',
      `The galactic core stays below the horizon here on ${date} — it peaks at ${round1(peak.altitudeDeg)}°. There is no direction to measure.`,
    )
  }

  const result = await atlas.skyglow({
    lat: place.lat,
    lon: place.lon,
    year: query.year,
    coreAzimuthDeg: peak.azimuthDeg,
    coreAltitudeDeg: peak.altitudeDeg,
  })
  if (!result) return fail('unavailable', ATLAS_UNAVAILABLE)
  return ok({ result, place, coreTime: peak.time })
}

/** One terrarium-encoded atlas tile, after the zoom and the tile range are checked. */
export async function lpTileAt(
  atlas: AtlasSource,
  tile: { year: LorenzYear; z: number; x: number; y: number },
): Promise<Outcome<LpTileImage>> {
  const { z: zoom, x: column, y: row } = tile
  if (zoom < LP_TILE_MIN_ZOOM || zoom > LP_TILE_MAX_ZOOM) {
    return fail(
      'invalid',
      `z must be inside ${LP_TILE_MIN_ZOOM}..${LP_TILE_MAX_ZOOM}; got z=${zoom}.`,
    )
  }
  const span = 2 ** zoom
  if (column >= span || row >= span) {
    return fail(
      'invalid',
      `x and y must be inside 0..${span - 1} at z${zoom}; got x=${column}, y=${row}.`,
    )
  }

  const image = await atlas.tile({ x: column, y: row, z: zoom, year: tile.year })
  if (!image) return fail('unavailable', 'Light Pollution Atlas unavailable.')
  return ok(image)
}
