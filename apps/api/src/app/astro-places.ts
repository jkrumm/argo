import type { Geocoder } from '../ports/astro.js'
import { coreTransit, galacticCorePosition } from '../lib/astro-ephemeris.js'
import { zonedTimeToUtc } from '../lib/astro-night.js'
import {
  DEFAULT_SITE,
  distanceKm,
  findSite,
  nearestSite,
  type AstroSite,
} from '../lib/astro-sites.js'

/**
 * How far the nearest known site may be before its measured core-direction sky
 * brightness stops meaning anything about the requested coordinates. Beyond
 * this the value is reported as unknown and drops out of the score, lowering
 * `coverage` — which is honest, where handing back Munich's 17.31 mag/arcsec²
 * for a request in Tenerife would not be.
 */
const DARKNESS_INFERENCE_RADIUS_KM = 150

/** Local wall-clock hour the core-peak search is anchored on — the middle of a shooting night. */
const CORE_SEARCH_ANCHOR_HOUR = 23

/** Half-width and resolution of the sweep around transit, in hours. Matches the research POC. */
const CORE_SEARCH_SPAN_HOURS = 6
const CORE_SEARCH_STEP_HOURS = 0.25

export type AtlasPlace = { lat: number; lon: number; timeZone: string; siteId: string | null }

export type ResolvedPlace = {
  lat: number
  lon: number
  name: string
  timeZone: string
  coreDirectionMpsas: number | null
  domePenaltyMag: number | null
  darknessSource: 'site' | 'nearest-site' | 'query' | 'unknown'
  site: AstroSite | null
}

export type WindowPlaceQuery = {
  site?: string | undefined
  lat?: number | undefined
  lon?: number | undefined
  city?: string | undefined
  coreMpsas?: number | undefined
}

type InferredDarkness = Pick<
  ResolvedPlace,
  'coreDirectionMpsas' | 'domePenaltyMag' | 'darknessSource'
>

/**
 * Core-direction darkness for a raw coordinate: the caller's override, the
 * nearest site's measurement, or nothing.
 *
 * The dome penalty rides along because it is measured in the same pass — but
 * only when the brightness itself was measured. An overridden brightness has no
 * zenith to be a penalty against, so it reports null rather than a number that
 * belongs to a different sky.
 */
function inferCoreDarkness(
  lat: number,
  lon: number,
  override: number | undefined,
): InferredDarkness {
  if (override !== undefined) {
    return { coreDirectionMpsas: override, domePenaltyMag: null, darknessSource: 'query' }
  }
  const near = nearestSite(lat, lon)
  if (distanceKm({ lat, lon }, near) > DARKNESS_INFERENCE_RADIUS_KM) {
    return { coreDirectionMpsas: null, domePenaltyMag: null, darknessSource: 'unknown' }
  }
  return {
    coreDirectionMpsas: near.coreDirectionMpsas,
    domePenaltyMag: near.domePenaltyMag,
    darknessSource: 'nearest-site',
  }
}

export async function resolvePlace(
  geocoder: Geocoder,
  query: WindowPlaceQuery,
): Promise<ResolvedPlace | null> {
  if (query.site) {
    const site = findSite(query.site)
    if (!site) return null
    return {
      lat: site.lat,
      lon: site.lon,
      name: site.name,
      timeZone: site.timeZone,
      coreDirectionMpsas: query.coreMpsas ?? site.coreDirectionMpsas,
      domePenaltyMag: query.coreMpsas === undefined ? site.domePenaltyMag : null,
      darknessSource: query.coreMpsas === undefined ? 'site' : 'query',
      site,
    }
  }

  if (query.lat !== undefined && query.lon !== undefined) {
    return {
      lat: query.lat,
      lon: query.lon,
      name: `${query.lat.toFixed(3)}, ${query.lon.toFixed(3)}`,
      timeZone: nearestSite(query.lat, query.lon).timeZone,
      ...inferCoreDarkness(query.lat, query.lon, query.coreMpsas),
      site: null,
    }
  }

  if (query.city) {
    const located = await geocoder.city(query.city)
    if (!located) return null
    return {
      lat: located.lat,
      lon: located.lon,
      name: located.city,
      // The geocoder knows the real timezone; the nearest site's is only a
      // fallback for a raw coordinate, which has no such lookup available.
      timeZone: located.timezone,
      ...inferCoreDarkness(located.lat, located.lon, query.coreMpsas),
      site: null,
    }
  }

  return {
    lat: DEFAULT_SITE.lat,
    lon: DEFAULT_SITE.lon,
    name: DEFAULT_SITE.name,
    timeZone: DEFAULT_SITE.timeZone,
    coreDirectionMpsas: query.coreMpsas ?? DEFAULT_SITE.coreDirectionMpsas,
    domePenaltyMag: query.coreMpsas === undefined ? DEFAULT_SITE.domePenaltyMag : null,
    darknessSource: query.coreMpsas === undefined ? 'site' : 'query',
    site: DEFAULT_SITE,
  }
}

/**
 * Location for the two atlas routes: `site` > `lat`+`lon` > the default site —
 * the same precedence `/astro/window` uses, minus the geocoder (a map lookup
 * always arrives with coordinates already).
 */
export function resolveAtlasPlace(query: {
  site?: string | undefined
  lat?: number | undefined
  lon?: number | undefined
}): AtlasPlace | null {
  if (query.site) {
    const site = findSite(query.site)
    if (!site) return null
    return { lat: site.lat, lon: site.lon, timeZone: site.timeZone, siteId: site.id }
  }
  if (query.lat !== undefined && query.lon !== undefined) {
    return {
      lat: query.lat,
      lon: query.lon,
      timeZone: nearestSite(query.lat, query.lon).timeZone,
      siteId: null,
    }
  }
  return {
    lat: DEFAULT_SITE.lat,
    lon: DEFAULT_SITE.lon,
    timeZone: DEFAULT_SITE.timeZone,
    siteId: DEFAULT_SITE.id,
  }
}

/**
 * `lat` and `lon` are only meaningful together — a lone one would otherwise
 * fall through `resolveAtlasPlace` to whichever fallback comes next (a named
 * site, or Munich), and these two endpoints' entire output is coordinate-
 * specific: a confidently wrong place is worse than a 422 naming the mistake.
 *
 * `GET /astro/window`'s `resolvePlace` deliberately keeps its own historical
 * fallback chain (`site` > `lat`+`lon` > `city` > Munich) — this check is
 * scoped to the two atlas point-lookup endpoints only.
 */
export function hasIncompleteCoordinatePair(query: {
  lat?: number | undefined
  lon?: number | undefined
}): boolean {
  return (query.lat === undefined) !== (query.lon === undefined)
}

/**
 * Where the galactic core peaks on a given night.
 *
 * Anchoring on the local 23:00 and solving for transit puts the search on the
 * right night rather than the right UTC day — the two differ for any timezone
 * far from UTC. The sweep either side of transit is what the research POC did
 * and is kept for the same reason: it makes the peak an observed maximum of the
 * same ephemeris the rest of the astro surface uses, not a closed-form claim.
 */
export function resolveCorePeak(args: {
  observer: { lat: number; lon: number }
  timeZone: string
  date: string
}): { time: Date; azimuthDeg: number; altitudeDeg: number } {
  const anchor = zonedTimeToUtc(
    {
      year: Number(args.date.slice(0, 4)),
      month: Number(args.date.slice(5, 7)),
      day: Number(args.date.slice(8, 10)),
      hour: CORE_SEARCH_ANCHOR_HOUR,
      minute: 0,
    },
    args.timeZone,
  )
  const transit = coreTransit(args.observer, anchor)

  let peak = { time: transit, azimuthDeg: 180, altitudeDeg: -90 }
  for (let h = -CORE_SEARCH_SPAN_HOURS; h <= CORE_SEARCH_SPAN_HOURS; h += CORE_SEARCH_STEP_HOURS) {
    const time = new Date(transit.getTime() + h * 3_600_000)
    const position = galacticCorePosition(args.observer, time)
    if (position.altitude > peak.altitudeDeg) {
      peak = { time, azimuthDeg: position.azimuth, altitudeDeg: position.altitude }
    }
  }
  return peak
}
