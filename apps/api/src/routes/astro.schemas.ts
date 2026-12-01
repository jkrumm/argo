import { z } from 'zod'
import { CLOUD_RUINS_AT } from '../lib/astro-score.js'
import { LATEST_LORENZ_YEAR, LORENZ_YEARS, type LorenzYear } from '../lib/lorenz-decode.js'
import { LP_TILE_MAX_ZOOM, LP_TILE_MIN_ZOOM } from '../lib/lp-tile.js'

// The wire contract of the astro routes: every request and response schema, with the types the
// dashboard casts to. The routes are in astro.ts; the numbers behind them are in app/astro-*.ts.

/** Hard ceiling on the requested range. Beyond ~2 weeks no forecast means anything. */
const MAX_NIGHTS = 14

export const KillerSchema = z.object({
  id: z.string().describe('Stable machine id, e.g. `moon`'),
  label: z.string(),
  reason: z.string().describe('Human-readable, already contains the numbers'),
  cause: z
    .enum(['ridge', 'floor', 'never-rises'])
    .optional()
    .describe(
      'Stable tag for why the `core-altitude` gate failed, one of `ridge` (the measured skyline raised the floor), `floor` (the core stayed under the flat atmospheric floor) or `never-rises` (it never rose while dark); a client treats any other value as unknown and shows `reason`. Absent on other gates; read this, never `reason`, to branch',
    ),
})

export const FactorSchema = z.object({
  id: z.string(),
  label: z.string(),
  weight: z.number().describe('Relative importance; only ratios are meaningful'),
  value: z.number().nullable().describe('0..1, 1 is perfect. null = the upstream had no data'),
  weighted: z.number().nullable(),
  detail: z.string().optional().describe('One-line human summary of the current value'),
  ruinous: z
    .boolean()
    .optional()
    .describe(
      `Cloud factors only, when data exists: true when the cover is at or past the level where the layer has effectively taken the night (low ${CLOUD_RUINS_AT.low} %, mid ${CLOUD_RUINS_AT.mid} %, high ${CLOUD_RUINS_AT.high} %). A factor is scored, never a gate: \`ruinous\` does not make a night \`out\`.`,
    ),
})

export const ShootingWindowSchema = z.object({
  date: z.string().describe('Local calendar date the night starts on, YYYY-MM-DD'),
  start: z.string().describe('ISO 8601 UTC'),
  end: z.string().describe('ISO 8601 UTC'),
  localStart: z.string().describe('HH:MM in the location timezone'),
  localEnd: z.string().describe('HH:MM in the location timezone'),
  minutes: z.number().int(),
  peakTime: z.string().describe('ISO 8601 UTC — when the core is highest inside the window'),
  localPeakTime: z.string(),
  peakCoreAltitude: z.number().describe('degrees'),
  peakCoreAzimuth: z.number().describe('degrees from north through east'),
  maxMoonAltitude: z.number().describe('degrees; negative means the moon is down throughout'),
  minCoreClearance: z
    .number()
    .nullable()
    .describe(
      'Tightest gap between the core and the measured ridge at its own azimuth anywhere inside this window, degrees — how close the terrain came. Null when no skyline was resolved',
    ),
})

export const MoonSchema = z.object({
  illumination: z.number().describe('0..1 illuminated fraction at local midnight'),
  phase: z.number().describe('0..360°: 0 new, 90 first quarter, 180 full, 270 last quarter'),
  rise: z.string().nullable().describe('ISO 8601 UTC, or null if it does not rise this night'),
  set: z.string().nullable(),
})

export const WeatherSchema = z.object({
  cloudLow: z
    .number()
    .nullable()
    .describe(
      'mean % across the shooting window; a night with no window averages its astronomical-dark samples (sun below -6° when there are none), and that mean is what `cloudRuinsAt.low` is judged against',
    ),
  cloudMid: z.number().nullable().describe('mean % across the window'),
  cloudHigh: z.number().nullable().describe('mean % across the window'),
  transparency: z.number().nullable().describe('7Timer band, 1 (best) to 8'),
})

export const NightSchema = z.object({
  date: z.string().describe('Local calendar date the night starts on, YYYY-MM-DD'),
  verdict: z
    .enum(['excellent', 'good', 'marginal', 'poor', 'out'])
    .describe('`out` means a hard gate failed — see killers; it is not a low score'),
  score: z.number().describe('0..100. Always exactly 0 when verdict is `out`'),
  coverage: z
    .number()
    .describe('0..1 — share of the scoring weight that had upstream data behind it'),
  killers: z.array(KillerSchema),
  factors: z.array(FactorSchema),
  window: ShootingWindowSchema.nullable(),
  darkStart: z
    .string()
    .nullable()
    .describe('ISO 8601 UTC; null when there is no astronomical night'),
  darkEnd: z.string().nullable(),
  darkMinutes: z.number().int(),
  transit: z.string().describe('ISO 8601 UTC — galactic core upper transit'),
  localTransit: z.string(),
  maxCoreAltitude: z.number().describe('degrees at transit; ~12.8° is the Munich ceiling'),
  gateCoreAltitude: z
    .number()
    .nullable()
    .describe(
      'Core altitude, degrees, at the astronomically-dark sample that comes closest to clearing the core-altitude gate (smallest `coreGateDeg` minus altitude). The night passes that gate exactly when this is strictly above `coreGateDeg`. Null when there is no dark sample',
    ),
  coreGateDeg: z
    .number()
    .nullable()
    .describe(
      'The floor, degrees, at that same sample: the 8° atmospheric floor, raised to the measured ridge at the core azimuth plus the 2° framing margin when a committed skyline is resolved. Null when there is no dark sample',
    ),
  gateSampleTime: z.iso
    .datetime()
    .nullable()
    .describe(
      'ISO 8601 UTC instant of the sample behind `gateCoreAltitude`/`coreGateDeg`. Null when there is no dark sample',
    ),
  peakCoreClearanceDeg: z
    .number()
    .nullable()
    .describe(
      'Highest core altitude ABOVE the measured ridge while astronomically dark, degrees. Null when the location has no committed skyline (see `location.southHorizonDeg`) — a flat gate has nothing certain to say about clearance',
    ),
  moon: MoonSchema,
  weather: WeatherSchema,
})

export const HourlyPointSchema = z.object({
  time: z.string().describe('ISO 8601 UTC'),
  localTime: z.string().describe('HH:MM in the location timezone'),
  coreAltitude: z.number(),
  coreAzimuth: z.number(),
  sunAltitude: z.number(),
  sunAzimuth: z.number().describe('Degrees from north through east'),
  moonAltitude: z.number(),
  moonAzimuth: z.number().describe('Degrees from north through east'),
  astroDark: z.boolean(),
  coreClearance: z
    .number()
    .nullable()
    .describe(
      'coreAltitude minus the measured ridge at coreAzimuth, degrees. Null without a profile',
    ),
  moonBehindTerrain: z
    .boolean()
    .describe('True when the moon is above 0° but below the measured ridge at its own azimuth'),
  cloudLow: z.number().nullable(),
  cloudMid: z.number().nullable(),
  cloudHigh: z.number().nullable(),
})

export const LocationSchema = z.object({
  lat: z.number(),
  lon: z.number(),
  name: z.string(),
  timeZone: z.string(),
  coreDirectionMpsas: z
    .number()
    .nullable()
    .describe(
      'Measured sky brightness where the galactic core sits, mag/arcsec² — higher is darker. Null when no known site is close enough to infer it',
    ),
  domePenaltyMag: z
    .number()
    .nullable()
    .describe(
      'How many magnitudes brighter the core direction is than the zenith. Measured at the site when `darknessSource` is `site`; inherited verbatim from the nearest site (up to 150 km away) when it is `nearest-site`. Null when unknown or when `coreDirectionMpsas` was overridden by the caller',
    ),
  southHorizonDeg: z
    .number()
    .nullable()
    .describe(
      'Highest terrain horizon across the 150–215° arc the core crosses, degrees — the same figure GET /astro/sites publishes. Only present when the location resolved to a committed site (`siteId` non-null); null for a raw lat/lon or city, which never fetches a DEM here — scoring stays synchronous, GET /astro/horizon is the door for an arbitrary coordinate',
    ),
  darknessSource: z
    .enum(['site', 'nearest-site', 'query', 'unknown'])
    .describe(
      '`nearest-site` means it was inferred from the closest known site; `unknown` means none was close enough and sky darkness dropped out of the score',
    ),
  siteId: z.string().nullable(),
  nearestSiteId: z.string(),
  nearestSiteKm: z.number(),
})

export const WindowResponseSchema = z.object({
  location: LocationSchema,
  generatedAt: z.string(),
  nights: z.array(NightSchema).describe('One entry per requested night, earliest first'),
  verdict: z.enum(['excellent', 'good', 'marginal', 'poor', 'out']).describe('The best night’s'),
  score: z.number(),
  killers: z.array(KillerSchema).describe('Of the best night; empty unless every night is out'),
  bestDate: z
    .string()
    .nullable()
    .describe(
      'Date (YYYY-MM-DD) of the best-scoring night the top-level fields describe; set even when every night is out (then it is the first night, not the night closest to passing). Null only with no nights',
    ),
  moonMaxIllumination: z
    .number()
    .describe(
      'Moon-gate limit as a 0–1 fraction: a night fails the moon gate at or above it while the moon is up and clear of the skyline',
    ),
  cloudRuinsAt: z
    .object({ low: z.number(), mid: z.number(), high: z.number() })
    .describe(
      'Cloud cover (percent) at which each layer has effectively taken the night: the level `factors[].ruinous` is judged against, compared with `nights[].weather` (the mean over the shooting window; on a night with no window, the mean over the astronomical-dark samples, falling back to sun below -6°). A scored limit, never a gate',
    ),
  bestWindow: ShootingWindowSchema.nullable().describe('Null when no night in the range is usable'),
  summary: z
    .string()
    .nullable()
    .describe('One-sentence plain-English recommendation. Null when the model is unavailable'),
  detail: z.object({
    date: z.string(),
    hourly: z.array(HourlyPointSchema),
  }),
  sources: z.object({
    dwdIcon: z.boolean(),
    globalForecast: z.boolean(),
    sevenTimer: z.boolean(),
  }),
  attribution: z.string(),
})

export const SiteSchema = z.object({
  id: z.string(),
  name: z.string(),
  lat: z.number(),
  lon: z.number(),
  timeZone: z.string(),
  driveMinutes: z.number().int(),
  mpsas: z.number().describe('Zenith sky brightness, mag/arcsec² — higher is darker'),
  lpi: z.number().describe('Light Pollution Index: artificial over natural zenith brightness'),
  zone: z.string().describe('Lorenz zone band, `0a`..`7b`'),
  trend10yPercent: z.number().describe('Change in `lpi` from the 2016 atlas to `atlasYear`'),
  coreDirectionMpsas: z
    .number()
    .describe('Sky brightness where the galactic core sits — the number a frame actually sees'),
  domePenaltyMag: z.number().describe('How much darker the zenith reads than the core direction'),
  southHorizonDeg: z
    .number()
    .describe('Highest terrain horizon across the 150–215° arc the core crosses, degrees'),
  siteElevationM: z.number().describe('DEM elevation of the site, metres'),
  note: z.string(),
})

export const MeasurementSchema = z
  .object({
    atlasYear: z.number().int().describe('Lorenz atlas vintage every `mpsas`/`lpi`/`zone` reads'),
    computedOn: z.string().describe('ISO 8601 date the constants were last generated'),
    generator: z.string().describe('Script that produces them, and re-checks the acceptance table'),
  })
  .describe('Provenance of the committed per-site measurements — how stale these constants are')

export const WindowQuerySchema = z.object({
  site: z.string().optional().describe('Site id from GET /astro/sites. Wins over lat/lon and city'),
  lat: z.coerce.number().min(-90).max(90).optional().describe('Required together with lon'),
  lon: z.coerce.number().min(-180).max(180).optional(),
  city: z
    .string()
    .min(2)
    .optional()
    .describe('Geocoded via Open-Meteo. Used only if no site/latlon'),
  nights: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_NIGHTS)
    .optional()
    .describe('How many nights from tonight. Default 10'),
  detailDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe('Which night the hourly series covers. Default: the best night'),
  coreMpsas: z.coerce
    .number()
    .min(14)
    .max(22.5)
    .optional()
    .describe('Override the core-direction sky brightness (mag/arcsec²) for a raw lat/lon'),
  // Not `z.coerce.boolean()`: `Boolean('false')` is `true`, so coercion would
  // silently ignore the one value anyone ever passes here.
  summary: z
    .enum(['true', 'false'])
    .optional()
    .describe('Set `false` to skip the generated sentence and the model call entirely'),
})

// ── Light pollution / skyglow ────────────────────────────────────────────

const LORENZ_YEAR_OPTIONS = LORENZ_YEARS.map(String) as [string, ...string[]]

const YearQueryParam = z
  .enum(LORENZ_YEAR_OPTIONS)
  .optional()
  .describe(`Atlas vintage. Default ${LATEST_LORENZ_YEAR}, the latest published`)

export function parseYear(value: string | undefined): LorenzYear | undefined {
  return value === undefined ? undefined : (Number(value) as LorenzYear)
}

export const PointQuerySchema = z.object({
  site: z.string().optional().describe('Site id from GET /astro/sites. Wins over lat/lon'),
  lat: z.coerce.number().min(-90).max(90).optional().describe('Required together with lon'),
  lon: z.coerce.number().min(-180).max(180).optional(),
  year: YearQueryParam,
})

export const SkyglowQuerySchema = PointQuerySchema.extend({
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe('Local calendar date of the night. Default: today in the location timezone'),
})

export const LightPollutionResponseSchema = z.object({
  lat: z.number(),
  lon: z.number(),
  siteId: z.string().nullable().describe('Null when the request used a raw lat/lon'),
  year: z.number().int().describe('Atlas vintage the values were read from'),
  lpi: z
    .number()
    .describe("Lorenz's Light Pollution Index — artificial over natural zenith brightness"),
  mpsas: z.number().describe('Total zenith brightness, mag/arcsec². Higher is darker'),
  zone: z.string().describe('Lorenz zone band, `0a`..`7b`. Each whole step is ×3 in LPI'),
  trend10yPercent: z
    .number()
    .nullable()
    .describe(
      'Percent change in LPI from 2016 to `year`. Null when the change is not measurable — the 2016 tile was unavailable, or its cell reads exactly 0 and a ratio against it has no meaning',
    ),
  source: z.string(),
  attribution: z.string(),
})

export const SkyglowProfileSchema = z.object({
  azimuths: z.number().array().describe('Degrees from north through east, 0..355 in steps of 5'),
  altitudes: z.number().array().describe('Degrees above the horizon'),
  mpsas: z
    .number()
    .array()
    .array()
    .describe('[altitudeIndex][azimuthIndex] — ARTIFICIAL skyglow only, mag/arcsec²'),
  dominant: z
    .object({
      azimuthDeg: z.number(),
      compass: z.string().describe('16-point label, e.g. `NNE`'),
      mpsas: z.number(),
    })
    .describe('Brightest direction at 10° altitude — where the light dome sits'),
})

export const SkyglowResponseSchema = z.object({
  lat: z.number(),
  lon: z.number(),
  siteId: z.string().nullable(),
  year: z.number().int(),
  coreTime: z.string().describe('ISO 8601 UTC — the instant the core peaks on this night'),
  zenith: z.object({
    lpi: z.number(),
    mpsas: z.number().describe('Total zenith brightness, mag/arcsec²'),
    zone: z.string(),
  }),
  core: z.object({
    azimuthDeg: z.number().describe('Degrees from north through east'),
    altitudeDeg: z.number().describe('Degrees above the horizon at peak'),
    mpsas: z
      .number()
      .describe('Sky brightness where the camera points — artificial glow plus airglow'),
    domePenaltyMag: z
      .number()
      .describe('How many magnitudes darker the zenith reads than the core direction'),
  }),
  profile: SkyglowProfileSchema,
  model: z
    .object({
      hScatKm: z
        .number()
        .describe('Scattering scale height, km — how fast ground glow fades with altitude'),
      rangeKm: z.number().describe('How far the ray-march reaches outward from the site, km'),
      stepKm: z.number().describe('Distance between samples along each march ray, km'),
      coreRadiusKm: z
        .number()
        .describe(
          "The march's r0, km — keeps the site's own cell from behaving like a point source overhead",
        ),
      falloffExponent: z
        .number()
        .describe('Exponent on the `1 + (r/coreRadiusKm)^falloffExponent` falloff term'),
    })
    .describe('The ray-march kernel the numbers came out of — echoed so a result is reproducible'),
  source: z.string(),
  attribution: z.string(),
})

/**
 * `lat`/`lon` are both REQUIRED here, unlike `PointQuerySchema` — this route
 * has no `site` fallback and no default location, because the whole point is
 * answering for an arbitrary coordinate the map is scouting, not for one of
 * the four committed sites.
 */
export const HorizonQuerySchema = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lon: z.coerce.number().min(-180).max(180),
})

export const HorizonPointSchema = z.object({
  azimuthDeg: z.number().describe('Degrees from north through east'),
  altitudeDeg: z
    .number()
    .describe('Skyline altitude BEYOND the near field — the only band anything scores, degrees'),
  rangeM: z.number().describe('Distance to the obstruction that set altitudeDeg, metres'),
  summitM: z
    .number()
    .nullable()
    .describe(
      'Elevation of that obstruction, metres. Null when this azimuth had no far-band data at all',
    ),
  nearAltitudeDeg: z
    .number()
    .describe(
      'Highest ground WITHIN the near field, degrees — advisory, DEM-unstable at this range',
    ),
})

export const HorizonResponseSchema = z.object({
  lat: z.number(),
  lon: z.number(),
  elevationM: z.number().describe('DEM elevation of the coordinate itself, metres'),
  profile: z.array(HorizonPointSchema).describe('One entry per azimuth, ascending from 0°'),
  south: z.object({
    maxDeg: z.number().describe('The gate — the ridge that can hide the core outright'),
    meanDeg: z.number().describe('How walled-in the whole southern sweep is'),
  }),
  tilesRequested: z.number().int(),
  tilesResolved: z.number().int(),
  complete: z
    .boolean()
    .describe('False when any DEM tile failed — the profile is then a partial measurement'),
  source: z.string(),
  demZoom: z.number().int().describe('Web Mercator zoom the DEM was sampled at'),
  rangeM: z.number().describe('How far each ray was marched outward, metres'),
  stepM: z.number().describe('Distance between samples along each ray, metres'),
  nearFieldM: z.number().describe('Ray distance below which a sample is advisory-only, metres'),
  refractionK: z
    .number()
    .describe('Standard atmospheric refraction coefficient applied to every sample'),
  azimuthStepDeg: z.number().describe('Azimuth resolution of the profile, degrees'),
  southArc: z
    .object({ fromDeg: z.number(), toDeg: z.number() })
    .describe('The bearing range `south` is computed over — the arc the core actually crosses'),
})

// ── Annual visibility budget ────────────────────────────────────────────

/**
 * `lat`/`lon` mirror `HorizonQuerySchema`'s bounds, but are OPTIONAL here:
 * `site`, when given, resolves the location on its own and lat/lon are never
 * read. Exactly one of `site` or `lat`+`lon` must be present — checked in the
 * handler, because that is a cross-field rule the JSON Schema this produces
 * cannot express.
 */
export const VisibilityQuerySchema = z.object({
  site: z
    .string()
    .optional()
    .describe(
      "Site id from GET /astro/sites. When given, uses that site's committed lat/lon/horizonDeg directly and skips coordinate resolution entirely — lat/lon and horizon are ignored",
    ),
  lat: z.coerce
    .number()
    .min(-90)
    .max(90)
    .optional()
    .describe('Required together with lon, unless site is given'),
  lon: z.coerce.number().min(-180).max(180).optional(),
  year: z.coerce
    .number()
    .int()
    .min(1900)
    .max(2100)
    .optional()
    .describe('Calendar year to integrate, UTC. Default: the current UTC year'),
  horizon: z
    .enum(['site', 'measure', 'none'])
    .optional()
    .describe(
      "How to resolve the skyline for a raw lat/lon — ignored when `site` is given. `site` (default): use a committed site's skyline ONLY when the coordinate resolves to one exactly, otherwise flat. `measure`: fetch a live terrain profile for this exact coordinate, the same door GET /astro/horizon uses. `none`: flat only, no DEM fetch",
    ),
})

export const VisibilityGateSchema = z.object({
  minutes: z.number().int().describe('Total minutes in the year meeting this gate'),
  byMonth: z
    .number()
    .int()
    .array()
    .length(12)
    .describe('Minutes per calendar UTC month, index 0 = January'),
})

export const VisibilityResponseSchema = z.object({
  lat: z.number(),
  lon: z.number(),
  siteId: z
    .string()
    .nullable()
    .describe(
      'Non-null when `site` was given, or a raw lat/lon landed exactly on a committed site',
    ),
  year: z.number().int(),
  darkMinutes: z.number().int().describe('Minutes of astronomical night in the year'),
  flat: VisibilityGateSchema.describe(
    'Core above the flat atmospheric floor, moon down at 0° or under the illumination ceiling',
  ),
  terrain: VisibilityGateSchema.describe(
    '…and above max(atmosphericFloorDeg, skyline at the core’s azimuth + framingMarginDeg). Equals `flat` when horizonSource is `none`',
  ),
  terrainMoon: VisibilityGateSchema.describe(
    '…and the moon also counts as down when it sits behind the skyline at its own azimuth',
  ),
  peakCoreAltitudeDeg: z.number().describe('Highest core altitude reached during darkness'),
  peakClearanceDeg: z
    .number()
    .nullable()
    .describe(
      'Highest core clearance above the skyline during darkness. Null when horizonSource is `none`',
    ),
  peakClearanceDate: z
    .string()
    .nullable()
    .describe('ISO date of peakClearanceDeg. Null when horizonSource is `none`'),
  terrainBindsFraction: z
    .number()
    .describe(
      'Share of flat-gate minutes where the skyline plus margin was the tighter floor, 0..1',
    ),
  horizonSource: z.enum(['site', 'measured', 'none']).describe('Which skyline this answer used'),
  horizonComplete: z
    .boolean()
    .optional()
    .describe(
      'Only present when horizonSource is `measured` — false means at least one DEM tile failed and the profile is provisional',
    ),
  stepMinutes: z
    .number()
    .int()
    .describe('Sample spacing the annual integral was walked at, minutes'),
  atmosphericFloorDeg: z.number().describe('The flat core-altitude floor, before any terrain'),
  framingMarginDeg: z
    .number()
    .describe('Sky the frame needs above the ridge, added to the skyline'),
  maxMoonIllumination: z
    .number()
    .describe('Moon illuminated fraction above which the moon always counts as up'),
})

/**
 * Path params for the raster tile route.
 *
 * `y` carries the `.png` suffix rather than the route path: Elysia binds
 * `:y.png` as a parameter literally NAMED `y.png` (verified — it does not strip
 * the suffix), so the honest form is a plain `:y` segment whose value is
 * `"89.png"`. The suffix is REQUIRED, so the tile URL has exactly one shape.
 *
 * All three coordinates are matched as CANONICAL decimal strings rather than
 * coerced numbers, and that is the load-bearing half of "exactly one shape":
 * `z.coerce.number()` runs `Number()`, which happily accepts `0x87`, `1e2`,
 * `0135` and `%20135` as 135 — five URLs for one tile, each of which a browser
 * and Cloudflare would cache as a separate 30-day copy. The regex admits `0` or
 * a leading non-zero digit, and nothing else.
 *
 * The numeric bounds are cross-field (x and y run 0..2^z−1) or would not survive
 * the trip to JSON Schema, so they are checked in the handler.
 */
const CANONICAL_DECIMAL = /^(0|[1-9]\d{0,6})$/

export const LpTileParamsSchema = z.object({
  year: z.enum(LORENZ_YEAR_OPTIONS).describe('Atlas vintage'),
  z: z
    .string()
    .regex(CANONICAL_DECIMAL)
    .describe(`Web Mercator zoom, ${LP_TILE_MIN_ZOOM}..${LP_TILE_MAX_ZOOM}`),
  x: z.string().regex(CANONICAL_DECIMAL).describe('Tile column, 0..2^z-1'),
  y: z
    .string()
    .regex(/^(0|[1-9]\d{0,6})\.png$/)
    .describe('Tile row followed by the required `.png` suffix, e.g. `89.png`'),
})

/**
 * Wire shapes for the two routes that return a raw `Response` rather than
 * declaring an Elysia `response` schema — they do that to own their
 * Cache-Control/ETag headers and answer a bodiless 304, which costs Eden Treaty
 * the ability to infer the parsed body. Exported so a client casts to THIS
 * rather than to a hand-mirrored copy that is free to drift.
 */
export type HorizonResponse = z.infer<typeof HorizonResponseSchema>
export type VisibilityResponse = z.infer<typeof VisibilityResponseSchema>
