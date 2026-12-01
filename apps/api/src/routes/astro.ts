import { Elysia } from 'elysia'
import { z } from 'zod'
import { createHash } from 'node:crypto'
import { lightPollutionAt, lpTileAt, skyglowAt } from '../app/astro-atlas.js'
import type { FailureKind } from '../app/astro-outcome.js'
import { horizonAt, visibilityAt } from '../app/astro-terrain.js'
import { createAstroWindow } from '../app/astro-window.js'
import type { LorenzYear } from '../lib/lorenz-decode.js'
import { ASTRO_SITE_MEASUREMENTS, ASTRO_SITES } from '../lib/astro-sites.js'
import type { AppDeps } from '../ports/deps.js'
import {
  HorizonResponseSchema,
  HorizonQuerySchema,
  LightPollutionResponseSchema,
  LpTileParamsSchema,
  MeasurementSchema,
  parseYear,
  PointQuerySchema,
  SiteSchema,
  SkyglowQuerySchema,
  SkyglowResponseSchema,
  VisibilityQuerySchema,
  VisibilityResponseSchema,
  WindowQuerySchema,
  WindowResponseSchema,
} from './astro.schemas.js'
import {
  serializeHorizon,
  serializeLightPollution,
  serializeSkyglow,
  serializeVisibility,
} from './astro.serialize.js'

export {
  HorizonResponseSchema,
  KillerSchema,
  VisibilityResponseSchema,
  type HorizonResponse,
  type VisibilityResponse,
} from './astro.schemas.js'

/**
 * 30 days. The atlas publishes once a year — but a vintage CAN be republished,
 * so not `immutable`.
 *
 * `private`, not `public`: the route is behind `authGuard`, and RFC 9111 §3.5
 * says a shared cache MUST NOT store a response to an `Authorization`-bearing
 * request UNLESS it carries `public`/`s-maxage`/`must-revalidate`. Saying
 * `public` is therefore the exact directive that would let the Cloudflare Tunnel
 * in front of argo.jkrumm.com keep a `.png` and replay it to callers with no
 * token. `private` buys the same browser caching without granting that.
 */
const LP_TILE_CACHE_CONTROL = 'private, max-age=2592000, stale-while-revalidate=86400'

/**
 * A partially covered render is provisional, so nothing may keep it.
 *
 * `fetchLpTile` already declines to cache it in-process precisely so the next
 * request re-tries the missing atlas tiles; handing the browser a 30-day copy
 * would pin the very bytes the client refused to keep. The unresolved region
 * encodes 22.00 — "pristine natural sky" — so a 20 s upstream blip during a z5
 * render would otherwise leave a fabricated dark zone over a city for a month.
 */
const LP_TILE_PARTIAL_CACHE_CONTROL = 'no-store'

/** Terrain does not move — the same 30-day/`private` reasoning as `LP_TILE_CACHE_CONTROL` above. */
const HORIZON_CACHE_CONTROL = 'private, max-age=2592000, stale-while-revalidate=86400'

/**
 * A partial profile is a fabricated horizon, not a measurement — caching it
 * for 30 days would pin the lie (the lesson `097e67b` paid for once already,
 * for the light-pollution tile route). `fetchHorizonProfile` already declines
 * to persist a partial result anywhere, so the next request re-tries the
 * missing DEM tiles; a browser-side copy would defeat that.
 */
const HORIZON_PARTIAL_CACHE_CONTROL = 'no-store'

/**
 * A JSON body of a route that answers with a raw `Response`, documented in `detail.responses` and
 * not in `response:`: the plugin lets a `response:` map replace those, which would drop the 304.
 * Nothing validates it at run time; the serializer's return type keeps it true.
 */
const jsonContent = (schema: z.ZodType) => ({
  'application/json': { schema: z.toJSONSchema(schema) as object },
})

/** The body of a `status(code, message)` answer. */
const textContent = { 'text/plain': { schema: { type: 'string' as const } } }

/** Same derivation as `lpTileEtag` in `../clients/lorenz-atlas.ts` — hash the body once, not per hit. */
function horizonEtag(body: string): string {
  return `"${createHash('sha256').update(body).digest('hex').slice(0, 32)}"`
}

/**
 * A complete answer is deterministic in (lat, lon, year, horizon source)
 * forever — terrain does not move and the calendar year is fixed. Same
 * 30-day/`private` reasoning as `HORIZON_CACHE_CONTROL`.
 *
 * Only when `year` is IN THE URL, though. See {@link VISIBILITY_CLOCK_CACHE_CONTROL}.
 */
const VISIBILITY_CACHE_CONTROL = 'private, max-age=2592000, stale-while-revalidate=86400'

/**
 * When `year` is omitted it defaults to the CURRENT UTC year, which makes the
 * answer a function of the clock rather than of the URL. Thirty days of
 * `max-age` on that means a browser that asked in December keeps serving the
 * old year's budget well into January without ever revalidating — the one way
 * this endpoint can be confidently wrong.
 *
 * `no-cache` still stores the body and still gets a 304 off the ETag, so the
 * saving that matters (never recomputing the 373 ms integral, never refetching
 * the DEM) is intact; it just cannot answer from the cache without asking.
 * `/astro/tiles/lp/{year}/…` does not need this because the vintage is in its
 * path.
 */
const VISIBILITY_CLOCK_CACHE_CONTROL = 'private, no-cache'

/**
 * A `horizon=measure` answer built on an incomplete DEM profile is provisional
 * — same rule and reason as `HORIZON_PARTIAL_CACHE_CONTROL`: caching it would
 * pin a fabricated annual budget for 30 days instead of letting the next
 * request re-try the missing tiles.
 */
const VISIBILITY_PARTIAL_CACHE_CONTROL = 'no-store'

/** The status each way a use case can refuse maps to. */
const FAILURE_STATUS = {
  'not-found': 404,
  invalid: 422,
  unavailable: 502,
} as const satisfies Record<FailureKind, number>

/**
 * The astro routes: they parse the request, call a use case in `app/astro-*.ts` over the ports in
 * `deps.astro` and map the answer to a status, a header or a body.
 */
export function astroRoutes({ astro, clock }: Pick<AppDeps, 'astro' | 'clock'>) {
  const astroWindow = createAstroWindow(astro)

  return new Elysia({ prefix: '/astro' })
    .get(
      '/window',
      async ({ query, status }) => {
        const outcome = await astroWindow(query, clock())
        if (!outcome.ok)
          return status(FAILURE_STATUS[outcome.failure.kind], outcome.failure.message)
        return outcome.value
      },
      {
        query: WindowQuerySchema,
        response: { 200: WindowResponseSchema, 404: z.string() },
        detail: {
          tags: ['Astro & Marine'],
          summary: 'Score the next N nights for Milky Way nightscape photography',
          description:
            'Answers "is tonight (or this week) worth going out for?" for one place. Every night in the range gets a verdict from hard gates (galactic-core altitude above 8° AND above the measured terrain skyline plus a 2° framing margin when the location resolved to a committed site — see `location.southHorizonDeg`; moon under 25% illuminated, or below the horizon, or behind that same skyline; and true astronomical night that overlaps the core window) plus weighted factors (low/mid/high cloud, atmospheric transparency, the measured sky brightness in the direction the core sits, and — only when a skyline was resolved — how many degrees of clear sky the core keeps above the ridge, `peakCoreClearanceDeg` on each night and `coreClearance` per hour). A night gated on terrain names the ridge in `killers` (`"the ridge to the south stands at X° — the core peaks at Y° and never clears it"`, emitted only when that ridge is the TIGHTER floor and the core did clear the flat 8° one, so a December night whose core never rose still reports the flat-floor reason) rather than the generic flat-floor message. A night that fails a gate returns verdict `out` with a named reason in `killers` — that is different information from a low score and the two are never conflated. Top-level `verdict`/`score`/`bestWindow`/`killers` describe the BEST night in the range, not tonight; `nights[]` carries every night for an at-a-glance strip, and `detail.hourly` carries the 30-minute series for one night (the best one unless `detailDate` says otherwise). Location resolves in the order `site` > `lat`+`lon` > `city` > Munich; a raw lat/lon inherits `coreDirectionMpsas` from the nearest known site within 150 km, unless `coreMpsas` overrides it — beyond that radius `darknessSource` is `unknown`, darkness drops out of the score and `coverage` falls. Terrain is different: it is ONLY applied when the location resolved to one of the four committed sites (`?site=`) — a raw lat/lon never fetches a DEM here, so scoring stays synchronous and I/O-free; use GET /astro/horizon for an arbitrary coordinate\'s profile. All astronomy is computed locally from an ephemeris and never by a model — `summary` is the one model-generated field and is null when the model is unavailable. For the candidate sites and their measured sky use GET /astro/sites.',
          security: [{ BearerAuth: [] }],
        },
      },
    )
    .get(
      '/sites',
      () => ({
        data: ASTRO_SITES.map((site) => ({ ...site })),
        total: ASTRO_SITES.length,
        measurement: { ...ASTRO_SITE_MEASUREMENTS },
      }),
      {
        response: z.object({
          data: z.array(SiteSchema),
          total: z.number().int(),
          measurement: MeasurementSchema,
        }),
        detail: {
          tags: ['Astro & Marine'],
          summary: 'List the candidate drive-to observing sites',
          description:
            'The candidate observing sites with their MEASURED sky and terrain, and their drive time from Munich. Pass an `id` from here as `?site=` to GET /astro/window. Per site: `mpsas`/`lpi`/`zone`/`trend10yPercent` from the Lorenz light-pollution atlas at the zenith, `coreDirectionMpsas` + `domePenaltyMag` for the direction a Milky Way frame actually points, `southHorizonDeg` from a terrain-DEM horizon sweep across the arc the core crosses, and `siteElevationM`. These are committed constants rather than a per-request lookup because they move on a yearly cadence at most — the atlas publishes once a year and the mountains never; `measurement` names the atlas vintage `trend10yPercent` runs to and the date the constants were last generated, so a caller can tell how stale they are. Rank on `coreDirectionMpsas`, not on `mpsas`: the darkest zenith of the set is 0.22 mag BRIGHTER than the runner-up where the core sits, because its towns lie south, and that flip is the whole reason a site picker needs both numbers.',
          security: [{ BearerAuth: [] }],
        },
      },
    )
    .get(
      '/light-pollution',
      async ({ query, status }) => {
        const outcome = await lightPollutionAt(astro.atlas, {
          ...query,
          year: parseYear(query.year),
        })
        if (!outcome.ok)
          return status(FAILURE_STATUS[outcome.failure.kind], outcome.failure.message)
        return serializeLightPollution(outcome.value.point, outcome.value.siteId)
      },
      {
        query: PointQuerySchema,
        response: {
          200: LightPollutionResponseSchema,
          404: z.string(),
          422: z.string(),
          502: z.string(),
        },
        detail: {
          tags: ['Astro & Marine'],
          summary: 'Zenith light pollution for a coordinate, from the Lorenz atlas',
          description:
            "Returns measured ZENITH sky brightness for one point: `lpi` (artificial over natural zenith brightness), `mpsas` (total zenith brightness in mag/arcsec², higher is darker), the Lorenz `0a`..`7b` zone band, and `trend10yPercent` (the change in LPI from the 2016 atlas to the requested year, which runs +25% per decade at some German sites and flat at others). Values come from David J. Lorenz's binary tiles at 30-arcsec resolution; `year` selects the vintage (2016, 2020, 2022, 2023, 2024, 2025 — default the latest). Location resolves `site` > `lat`+`lon` > Munich. A subjective whole-sky darkness class is deliberately NOT offered: those scales are driven mostly by light domes near the horizon, which a zenith map cannot produce, and the atlas author asks explicitly that the two not be conflated. Treat absolute `mpsas` as ±0.2 mag, because the 22.0 mag/arcsec² natural baseline it is measured against is a convention rather than a constant. This endpoint describes the part of the sky a Milky Way frame never contains; for the direction that actually matters use GET /astro/skyglow, and for the full go/no-go verdict use GET /astro/window. Returns 422 when only one of `lat`/`lon` is given, and 502 when the atlas is unreachable — there is no cached or modelled value to degrade to.",
          security: [{ BearerAuth: [] }],
        },
      },
    )
    .get(
      '/skyglow',
      async ({ query, status }) => {
        const outcome = await skyglowAt(
          astro.atlas,
          { ...query, year: parseYear(query.year) },
          clock(),
        )
        if (!outcome.ok)
          return status(FAILURE_STATUS[outcome.failure.kind], outcome.failure.message)
        const { result, place, coreTime } = outcome.value
        return serializeSkyglow(result, place, coreTime)
      },
      {
        query: SkyglowQuerySchema,
        response: {
          200: SkyglowResponseSchema,
          404: z.string(),
          422: z.string(),
          502: z.string(),
        },
        detail: {
          tags: ['Astro & Marine'],
          summary: 'Direction-resolved skyglow and the sky brightness where the core actually sits',
          description:
            'Returns an azimuth × altitude rose of ARTIFICIAL skyglow around one point (`profile.mpsas[altitudeIndex][azimuthIndex]`, azimuths 0–355° in 5° steps, altitudes 5/8/10/13/15/20/30°), the dominant light-dome direction at 10°, and — the number this endpoint exists for — `core.mpsas`: sky brightness in the direction the galactic core peaks on this night, with `core.domePenaltyMag` giving how many magnitudes darker the published zenith figure reads than that direction. It re-orders real sites: the darkest zenith of the four shipped sites loses its lead entirely once the light dome sits where the camera points. Every number is a deterministic ray-march over Lorenz atlas tiles weighted by a scattering kernel (echoed back in `model`); NO model computes any figure here, and the ephemeris behind `coreTime`/`core.azimuthDeg`/`core.altitudeDeg` is the same one GET /astro/window uses. `profile` is artificial glow ALONE — airglow enters only `core.mpsas`, so the rose reads as "what the lights cost me". `date` (YYYY-MM-DD) picks the night and defaults to today in the location timezone; `year` picks the atlas vintage; location resolves `site` > `lat`+`lon` > Munich. Absolute dome penalties move ±0.35 mag across nine kernel variants, but the ORDERING of sites is invariant across all nine — rank with this, do not quote it as a measurement. For the zenith value on its own use GET /astro/light-pollution. Returns 422 above ~61°N (where the core never clears the horizon and there is no direction to measure) or when only one of `lat`/`lon` is given, and 502 when the atlas is unreachable.',
          security: [{ BearerAuth: [] }],
        },
      },
    )
    .get(
      '/horizon',
      async ({ query, request, status }) => {
        const outcome = await horizonAt(astro.terrain, query)
        if (!outcome.ok)
          return status(FAILURE_STATUS[outcome.failure.kind], outcome.failure.message)
        const result = outcome.value

        const body = JSON.stringify(serializeHorizon(result))
        const headers: Record<string, string> = { 'content-type': 'application/json' }

        // A partial profile is a fabricated horizon — see HORIZON_PARTIAL_CACHE_CONTROL.
        if (!result.complete) {
          headers['cache-control'] = HORIZON_PARTIAL_CACHE_CONTROL
          return new Response(body, { headers })
        }

        const etag = horizonEtag(body)
        headers['cache-control'] = HORIZON_CACHE_CONTROL
        headers['etag'] = etag
        if (request.headers.get('if-none-match') === etag) {
          return new Response(null, { status: 304, headers })
        }
        return new Response(body, { headers })
      },
      {
        query: HorizonQuerySchema,
        // No `response` schema: this handler returns a raw `Response` so it can
        // set Cache-Control/ETag and answer a bodiless 304, the same pattern the
        // tile route below uses. The OpenAPI contract is declared in `detail.responses`.
        detail: {
          tags: ['Astro & Marine'],
          summary: 'Terrain horizon profile for an arbitrary coordinate, from the terrarium DEM',
          description:
            "Returns a per-azimuth terrain skyline for an ARBITRARY coordinate, from the same AWS terrarium ray-march that produces the four committed sites' `southHorizonDeg` in GET /astro/sites — this route answers the identical question for any point the map is scouting, at request time rather than as a committed constant. `profile[]` carries 72 rays, 5° apart: `altitudeDeg` is the skyline BEYOND 500 m and the only band anything should score against (compare it to the flat 8° atmospheric floor GET /astro/window gates on); `nearAltitudeDeg` is the highest ground WITHIN 500 m, shipped for a panorama chart to draw but never scored — inside 500 m a DEM sample is your own hillside plus vertical noise, not a skyline (`docs/ASTRO-HORIZON-RESEARCH.md` §3). `south` reduces `profile` to `southArc`, the bearing range the galactic core actually crosses — the same reduction the committed site constants use. `demZoom`/`rangeM`/`stepM`/`nearFieldM`/`refractionK`/`azimuthStepDeg` echo the model constants so a caller can render the profile honestly instead of assuming them. `complete: false` means at least one DEM tile failed to resolve and the profile is a partial measurement; such a response is `no-store`. A complete one caches hard for 30 days as `private` — terrain does not move, and the route is bearer-guarded so no shared cache may keep it — with a strong ETag, so `If-None-Match` gets a 304. Returns 422 when `lat`/`lon` are out of range or missing — both are required, there is no `site` fallback here — and 502 when the DEM is unreachable, or the coordinate's own tile could not be read, in which case there is no elevation to measure every other altitude against.",
          security: [{ BearerAuth: [] }],
          responses: {
            200: {
              description: 'Horizon profile, JSON — see the description for the field shape',
              content: jsonContent(HorizonResponseSchema),
            },
            304: { description: 'Not modified — the ETag matched' },
            422: {
              description:
                'lat or lon out of range or missing (the validation error body), or too close to the pole (plain text)',
              content: textContent,
            },
            502: {
              description: 'Terrarium DEM unavailable, or the coordinate’s own tile is missing',
              content: textContent,
            },
          },
        },
      },
    )
    .get(
      '/visibility',
      async ({ query, status, request }) => {
        const outcome = await visibilityAt(astro.terrain, query, clock())
        if (!outcome.ok)
          return status(FAILURE_STATUS[outcome.failure.kind], outcome.failure.message)
        const { horizonSource, horizonComplete } = outcome.value

        const body = JSON.stringify(serializeVisibility(outcome.value))
        const headers: Record<string, string> = { 'content-type': 'application/json' }

        // A `measure`d-but-incomplete profile is provisional — see
        // VISIBILITY_PARTIAL_CACHE_CONTROL.
        if (horizonSource === 'measured' && horizonComplete === false) {
          headers['cache-control'] = VISIBILITY_PARTIAL_CACHE_CONTROL
          return new Response(body, { headers })
        }

        const etag = horizonEtag(body)
        headers['cache-control'] =
          query.year === undefined ? VISIBILITY_CLOCK_CACHE_CONTROL : VISIBILITY_CACHE_CONTROL
        headers['etag'] = etag
        if (request.headers.get('if-none-match') === etag) {
          return new Response(null, { status: 304, headers })
        }
        return new Response(body, { headers })
      },
      {
        query: VisibilityQuerySchema,
        // No `response` schema — same reason as GET /astro/horizon: this
        // handler returns a raw `Response` for Cache-Control/ETag/304.
        detail: {
          tags: ['Astro & Marine'],
          summary: 'Annual visibility budget — is this spot worth the drive AT ALL',
          description:
            'Answers a different, more durable question than GET /astro/window: not "is tonight worth going out for" but "is this spot worth driving to at all". Deterministic and weather-free — depends only on latitude, an optional skyline and a calendar year — so unlike `/astro/window` it never touches a weather upstream or the model. Integrates the whole `year` (UTC, default the current one) on a 10-minute grid under three progressively honest gates, each a `{ minutes, byMonth }` pair (`byMonth` is UTC-month, index 0 = January): `flat` gates the core on the flat `atmosphericFloorDeg` alone (the same floor GET /astro/window uses); `terrain` additionally requires the core above `max(atmosphericFloorDeg, skyline at the core’s azimuth + framingMarginDeg)` — equal to `flat` whenever `horizonSource` is `none`; `terrainMoon` is `terrain` plus the moon counting as down when it sits behind that same skyline, not just below 0°, which recovers real usable time (a 34° northern wall gains one committed site 22% more usable minutes by blocking moonlight, not core exposure). `peakClearanceDeg`/`peakClearanceDate` name the single best night’s margin over the ridge; `terrainBindsFraction` says how often the skyline, not the atmosphere, was the tighter floor — 0 at the four committed sites on the pre-alpine plain, 41–100% once a scouted valley or summit is walled in (`docs/ASTRO-HORIZON-RESEARCH.md` §4.1). Location resolves `site` (wins, uses that site’s committed lat/lon/horizonDeg directly, lat/lon and `horizon` are ignored) or `lat`+`lon` together — there is no third fallback, a confidently wrong place being worse than a 422 here. For a raw lat/lon, `horizon` picks how the skyline resolves: `site` (default) inherits a committed site’s skyline ONLY when the coordinate lands on one exactly — never the nearest one, which would silently hand a scouted valley a distant summit’s mountains — `measure` fetches a live profile for this exact coordinate via the same door as GET /astro/horizon (`horizonSource` reports `measured` and `horizonComplete` says whether every DEM tile resolved), and `none` scores flat only with no DEM fetch at all. `stepMinutes`/`atmosphericFloorDeg`/`framingMarginDeg`/`maxMoonIllumination` echo the model constants so a caller renders the budget honestly rather than assuming them. A complete answer is deterministic in (lat, lon, year, horizon source) forever, so it caches hard for 30 days as `private` with a strong ETag and a bodiless 304 on a matching `If-None-Match` — a `measure`d-but-incomplete profile is `no-store` instead, the same rule GET /astro/horizon and the light-pollution tiles use for a provisional measurement. Returns 404 for an unknown `site` id, 422 when lat/lon are incomplete or out of range, neither `site` nor a full lat/lon pair was given, or `year` is outside 1900..2100, and 502 when `horizon=measure` and the DEM is unreachable.',
          security: [{ BearerAuth: [] }],
          responses: {
            200: {
              description:
                'Annual visibility budget, JSON — see the description for the field shape',
              content: jsonContent(VisibilityResponseSchema),
            },
            304: { description: 'Not modified — the ETag matched' },
            404: { description: 'Unknown `site` id', content: textContent },
            422: {
              description:
                'lat/lon incomplete, or neither site nor lat+lon was given (plain text); lat, lon out of range or year outside 1900..2100 (the validation error body)',
              content: textContent,
            },
            502: {
              description:
                'horizon=measure and the terrarium DEM is unreachable, or the coordinate’s own tile could not be read',
              content: textContent,
            },
          },
        },
      },
    )
    .get(
      '/tiles/lp/:year/:z/:x/:y',
      async ({ params, request, status }) => {
        const outcome = await lpTileAt(astro.atlas, {
          year: Number(params.year) as LorenzYear,
          z: Number(params.z),
          x: Number(params.x),
          y: Number(params.y.slice(0, -'.png'.length)),
        })
        if (!outcome.ok)
          return status(FAILURE_STATUS[outcome.failure.kind], outcome.failure.message)
        const tile = outcome.value

        const etag = tile.etag
        // A partial render must not outlive the request that produced it — see
        // LP_TILE_PARTIAL_CACHE_CONTROL.
        const partial = tile.tilesResolved < tile.tilesRequested
        const headers: Record<string, string> = {
          'content-type': 'image/png',
          'cache-control': partial ? LP_TILE_PARTIAL_CACHE_CONTROL : LP_TILE_CACHE_CONTROL,
          etag,
        }
        // A map re-requests the same tiles constantly; a 304 saves the body but
        // still has to carry the validators the browser will reuse.
        if (request.headers.get('if-none-match') === etag) {
          return new Response(null, { status: 304, headers })
        }
        return new Response(tile.png, { headers })
      },
      {
        params: LpTileParamsSchema,
        // No `response` schema: the 200 body is binary PNG, which Zod cannot
        // describe and Elysia would try to serialize. The OpenAPI contract for
        // it is declared by hand in `detail.responses` below.
        detail: {
          tags: ['Astro & Marine'],
          summary: 'Light-pollution raster tile, terrarium-encoded for client-side colouring',
          description:
            "Returns a 256×256 PNG of sky brightness for one Web Mercator tile, at `/astro/tiles/lp/{year}/{z}/{x}/{y}.png` (the `.png` suffix is part of the path). The payload is DATA, not a picture: each pixel is terrarium-encoded, so `mpsas = (R*256 + G + B/256 - 32768) / 100` — total zenith brightness in mag/arcsec², higher is darker. Blue is always 0 (the unit is 1/100 mag, not 1/256). The palette is applied CLIENT-side by MapLibre's `color-relief` layer over a `raster-dem` source, which is what lets the map use Argo's own ramp instead of the atlas author's colour scheme. Pixels with no atlas coverage encode 22.00, the natural sky, and a tile lying entirely outside the atlas's 65°S–75°N band renders flat 22.00 rather than erroring — that is a permanent answer, not an outage. Zoom is limited to z5..z9: below that a tile spans more than the request is worth rendering, above it the atlas's own 30-arcsec grid is already coarser than the pixels. `year` picks the vintage (2016, 2020, 2022, 2023, 2024, 2025). Coordinates must be canonical decimals (no leading zeros, no hex or exponent forms), so one tile has exactly one URL. Cached hard for 30 days as `private` — the data changes once a year, and the route is bearer-guarded, so no shared cache may keep it — and served with a strong ETag, so `If-None-Match` gets a 304; a partially covered render is returned `no-store` instead, since it is provisional. For a single numeric lookup use GET /astro/light-pollution; for the direction-resolved dome use GET /astro/skyglow. Returns 422 for a zoom outside z5..z9, a non-canonical coordinate, or an x/y outside 0..2^z-1, and 502 when the atlas is unreachable.",
          security: [{ BearerAuth: [] }],
          responses: {
            200: {
              description: 'Terrarium-encoded PNG tile',
              content: { 'image/png': { schema: { type: 'string', format: 'binary' } } },
            },
            304: { description: 'Not modified — the ETag matched' },
            422: { description: 'Zoom or tile coordinate malformed, or outside the served range' },
            502: { description: 'Light Pollution Atlas unavailable' },
          },
        },
      },
    )
}
