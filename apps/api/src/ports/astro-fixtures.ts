import { createHash } from 'node:crypto'
import type { AstroUpstreams, CloudSeries, TransparencySeries } from '../clients/astro-upstreams.js'
import type { LightPollutionPoint, LpTileImage, SkyglowResult } from '../clients/lorenz-atlas.js'
import type { HorizonResult } from '../clients/terrarium-dem.js'
import { renderLpTilePng } from '../lib/lp-tile.js'
import { PROFILE_ALTITUDES, SKYGLOW_MODEL } from '../lib/skyglow.js'

// Stand-in answers of the astro ports, shaped like what the adapters return. The real decode, the
// ray-march and the DEM walk are pinned against committed tiles in clients/*.test.ts and lib/*.test.ts;
// the route tests own the layer above — location precedence, the ephemeris meeting the atlas, rounding
// and the error branches.

export function cloudSeries(
  from: Date,
  hours: number,
  value: { low: number; mid: number; high: number },
) {
  const series: CloudSeries = new Map()
  const start = Math.floor(from.getTime() / 3_600_000) * 3_600_000
  for (let i = 0; i < hours; i++) {
    series.set(start + i * 3_600_000, { ...value })
  }
  return series
}

export function transparencySeries(from: Date, slots: number, band: number) {
  const series: TransparencySeries = new Map()
  const start = Math.floor(from.getTime() / 3_600_000) * 3_600_000
  for (let i = 0; i < slots; i++) {
    series.set(start + i * 3 * 3_600_000, band)
  }
  return series
}

export function upstreams(overrides: Partial<AstroUpstreams> = {}): AstroUpstreams {
  return {
    cloud: cloudSeries(new Date('2026-08-14T00:00:00Z'), 24 * 20, { low: 5, mid: 10, high: 20 }),
    transparency: transparencySeries(new Date('2026-08-14T00:00:00Z'), 8 * 20, 2),
    health: { dwdIcon: true, globalForecast: true, sevenTimer: true },
    ...overrides,
  }
}

/**
 * Stand-in atlas values. The real decode and the ray-march are pinned against
 * committed tiles in `../lib/lorenz-decode.test.ts` and
 * `../clients/lorenz-atlas.test.ts`; these tests own the layer above — location
 * precedence, the ephemeris meeting the atlas, rounding, and the error branches.
 */
export function lightPollutionPoint(
  overrides: Partial<LightPollutionPoint> = {},
): LightPollutionPoint {
  return {
    lat: 48.1374,
    lon: 11.5755,
    year: 2025,
    lpi: 25.4941,
    mpsas: 18.4421,
    zone: '6b',
    trend10yPercent: 8.14,
    source: 'Light Pollution Atlas 2025, David J. Lorenz',
    ...overrides,
  }
}

export function skyglowResult(overrides: Partial<SkyglowResult> = {}): SkyglowResult {
  const azimuths = [0, 90, 180, 270]
  return {
    lat: 47.6,
    lon: 11.33,
    year: 2025,
    zenith: { lpi: 0.5114, mpsas: 21.5515, zone: '3a' },
    core: { azimuthDeg: 180.72, altitudeDeg: 13.451, mpsas: 19.9794, domePenaltyMag: 1.0294 },
    profile: {
      azimuths,
      altitudes: [...PROFILE_ALTITUDES],
      mpsas: PROFILE_ALTITUDES.map(() => azimuths.map(() => 21.4444)),
      calibration: 1,
      dominant: { azimuthDeg: 15, compass: 'NNE', mpsas: 19.8341 },
    },
    model: SKYGLOW_MODEL,
    source: 'Light Pollution Atlas 2025, David J. Lorenz',
    ...overrides,
  }
}

/**
 * A real rendered tile, not a byte stub: the route's ETag, its 304 branch and
 * the PNG signature assertion are only meaningful over bytes an encoder
 * actually produced. The encoding itself is pinned in `../lib/lp-tile.test.ts`.
 */
export function lpTileImage(overrides: Partial<LpTileImage> = {}): LpTileImage {
  const png = overrides.png ?? renderLpTilePng({ x: 135, y: 89, z: 8, sampler: () => 21.55 })
  return {
    png,
    year: 2025,
    tilesRequested: 4,
    tilesResolved: 4,
    // Same derivation the client uses — the route now reads `tile.etag`
    // straight off the deps result instead of hashing it itself.
    etag: `"${createHash('sha256').update(png).digest('hex').slice(0, 32)}"`,
    ...overrides,
  }
}

/**
 * Structurally valid but geometrically arbitrary — the route trusts whatever
 * `deps.horizon` hands back rather than re-deriving `south` from `profile`,
 * so these tests only need a shape, not real terrain.
 */
export function horizonResult(overrides: Partial<HorizonResult> = {}): HorizonResult {
  return {
    lat: 48.1374,
    lon: 11.5755,
    elevationM: 525,
    profile: {
      elevationM: 525,
      points: [
        { azimuthDeg: 0, altitudeDeg: -0.1234, rangeM: 600, summitM: 520, nearAltitudeDeg: -0.05 },
        {
          azimuthDeg: 180,
          altitudeDeg: 1.0219,
          rangeM: 54_000,
          summitM: 2_200,
          nearAltitudeDeg: -90,
        },
      ],
    },
    south: { maxDeg: 1.0219, meanDeg: 0.7 },
    tilesRequested: 96,
    tilesResolved: 96,
    complete: true,
    source: 'Terrarium DEM (SRTM/NED blend), AWS elevation-tiles-prod',
    ...overrides,
  }
}
