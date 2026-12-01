import type { z } from 'zod'
import type { LightPollutionPoint, SkyglowResult } from '../clients/lorenz-atlas.js'
import type { HorizonResult } from '../clients/terrarium-dem.js'
import { FRAMING_MARGIN_DEG } from '../lib/astro-night.js'
import { MIN_CORE_ALTITUDE } from '../lib/astro-score.js'
import {
  VISIBILITY_MAX_MOON_ILLUMINATION,
  VISIBILITY_STEP_MINUTES,
  type AnnualVisibility,
  type VisibilityGate,
} from '../lib/astro-visibility.js'
import { round1, round2, round3 } from '../lib/rounding.js'
import {
  HORIZON_AZIMUTH_STEP_DEG,
  HORIZON_DEM_ZOOM,
  HORIZON_RANGE_M,
  HORIZON_STEP_M,
  NEAR_FIELD_M,
  REFRACTION_K,
  SOUTH_ARC,
} from '../lib/terrain-horizon.js'
import type {
  HorizonResponseSchema,
  SkyglowResponseSchema,
  VisibilityGateSchema,
  VisibilityResponseSchema,
} from './astro.schemas.js'

// Domain values to the wire shapes of the atlas, horizon and visibility routes (the window's are in
// app/astro-window.ts, where the summary reads them too).

/** The atlas ships no licence; its author asks for this credit and nothing else. */
const ATLAS_ATTRIBUTION =
  'Light pollution from the Light Pollution Atlas by David J. Lorenz (djlorenz.github.io/astronomy). Ephemeris computed locally.'

export function serializeLightPollution(point: LightPollutionPoint, siteId: string | null) {
  return {
    lat: point.lat,
    lon: point.lon,
    siteId,
    year: point.year,
    lpi: round3(point.lpi),
    mpsas: round2(point.mpsas),
    zone: point.zone,
    trend10yPercent: point.trend10yPercent === null ? null : round1(point.trend10yPercent),
    source: point.source,
    attribution: ATLAS_ATTRIBUTION,
  }
}

export function serializeSkyglow(
  result: SkyglowResult,
  place: { siteId: string | null },
  coreTime: Date,
): z.infer<typeof SkyglowResponseSchema> {
  return {
    lat: result.lat,
    lon: result.lon,
    siteId: place.siteId,
    year: result.year,
    coreTime: coreTime.toISOString(),
    zenith: {
      lpi: round3(result.zenith.lpi),
      mpsas: round2(result.zenith.mpsas),
      zone: result.zenith.zone,
    },
    core: {
      azimuthDeg: round1(result.core.azimuthDeg),
      altitudeDeg: round1(result.core.altitudeDeg),
      mpsas: round2(result.core.mpsas),
      domePenaltyMag: round2(result.core.domePenaltyMag),
    },
    // No `topPolluters[]` here, even though doc §7 sketches one: naming the
    // cities behind a dome needs the GeoNames population kernel (model A), and
    // §2.2 drops that model outright. A named list is not derivable from the
    // atlas grid alone, and guessing one would be the only model-invented number
    // on this surface.
    profile: {
      azimuths: result.profile.azimuths,
      altitudes: result.profile.altitudes,
      mpsas: result.profile.mpsas.map((row) => row.map(round2)),
      dominant: {
        azimuthDeg: result.profile.dominant.azimuthDeg,
        compass: result.profile.dominant.compass,
        mpsas: round2(result.profile.dominant.mpsas),
      },
    },
    model: result.model,
    source: result.source,
    attribution: ATLAS_ATTRIBUTION,
  }
}

export function serializeHorizon(result: HorizonResult): z.infer<typeof HorizonResponseSchema> {
  return {
    lat: result.lat,
    lon: result.lon,
    elevationM: result.elevationM,
    profile: result.profile.points.map((point) => ({
      azimuthDeg: point.azimuthDeg,
      altitudeDeg: round2(point.altitudeDeg),
      rangeM: point.rangeM,
      summitM: Number.isFinite(point.summitM) ? point.summitM : null,
      nearAltitudeDeg: round2(point.nearAltitudeDeg),
    })),
    south: { maxDeg: round2(result.south.maxDeg), meanDeg: round2(result.south.meanDeg) },
    tilesRequested: result.tilesRequested,
    tilesResolved: result.tilesResolved,
    complete: result.complete,
    source: result.source,
    demZoom: HORIZON_DEM_ZOOM,
    rangeM: HORIZON_RANGE_M,
    stepM: HORIZON_STEP_M,
    nearFieldM: NEAR_FIELD_M,
    refractionK: REFRACTION_K,
    azimuthStepDeg: HORIZON_AZIMUTH_STEP_DEG,
    southArc: { fromDeg: SOUTH_ARC.fromDeg, toDeg: SOUTH_ARC.toDeg },
  }
}

function serializeVisibilityGate(gate: VisibilityGate): z.infer<typeof VisibilityGateSchema> {
  return { minutes: gate.minutes, byMonth: gate.byMonth }
}

export function serializeVisibility(args: {
  lat: number
  lon: number
  siteId: string | null
  horizonSource: 'site' | 'measured' | 'none'
  horizonComplete: boolean | undefined
  result: AnnualVisibility
}): z.infer<typeof VisibilityResponseSchema> {
  const { lat, lon, siteId, horizonSource, horizonComplete, result } = args
  return {
    lat,
    lon,
    siteId,
    year: result.year,
    darkMinutes: result.darkMinutes,
    flat: serializeVisibilityGate(result.flat),
    terrain: serializeVisibilityGate(result.terrain),
    terrainMoon: serializeVisibilityGate(result.terrainMoon),
    peakCoreAltitudeDeg: round1(result.peakCoreAltitudeDeg),
    peakClearanceDeg: result.peakClearanceDeg === null ? null : round1(result.peakClearanceDeg),
    peakClearanceDate: result.peakClearanceDate,
    terrainBindsFraction: round3(result.terrainBindsFraction),
    horizonSource,
    // Only present for `measured` — a spread rather than an explicit
    // `undefined` value, so `exactOptionalPropertyTypes` sees the key omitted
    // entirely for `site`/`none` instead of present-but-undefined.
    ...(horizonSource === 'measured' ? { horizonComplete: horizonComplete ?? false } : {}),
    stepMinutes: VISIBILITY_STEP_MINUTES,
    atmosphericFloorDeg: MIN_CORE_ALTITUDE,
    framingMarginDeg: FRAMING_MARGIN_DEG,
    maxMoonIllumination: VISIBILITY_MAX_MOON_ILLUMINATION,
  }
}
