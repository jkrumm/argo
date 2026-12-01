import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { createApp } from '../app.js'
import type { CloudSeries } from '../clients/astro-upstreams.js'
import { MAX_HORIZON_TILES } from '../clients/terrarium-dem.js'
import { CLOUD_RUINS_AT } from '../lib/astro-score.js'
import { ASTRO_SITE_MEASUREMENTS, findSite } from '../lib/astro-sites.js'
import { SKYGLOW_MODEL } from '../lib/skyglow.js'
import {
  HORIZON_AZIMUTH_STEP_DEG,
  HORIZON_DEM_ZOOM,
  HORIZON_RANGE_M,
  HORIZON_STEP_M,
  NEAR_FIELD_M,
  REFRACTION_K,
  SOUTH_ARC,
} from '../lib/terrain-horizon.js'
import {
  fakeAstroSources,
  fakeAtlasSource,
  fakeCompleter,
  fakeGeocoder,
  fakeTerrainSource,
  fakeWeatherSource,
} from '../ports/astro-fakes.js'
import {
  horizonResult,
  lightPollutionPoint,
  lpTileImage,
  upstreams,
} from '../ports/astro-fixtures.js'
import { FAKE_API_SECRET, fakeDeps } from '../ports/fakes.js'
import { HorizonResponseSchema, KillerSchema, VisibilityResponseSchema } from './astro.js'

const SECRET = FAKE_API_SECRET

/**
 * Every case pins the clock. A route whose answer is literally "tonight" is
 * otherwise a different test every day — and the August/December split is what
 * separates a usable night from a gated one at this latitude.
 */
const AUGUST = new Date('2026-08-15T12:00:00Z')
const DECEMBER = new Date('2026-12-15T12:00:00Z')

/** What a case can replace in the fakes: the answer of one port call, or the clock. */
type Overrides = {
  now?: () => Date
  fetchUpstreams?: NonNullable<Parameters<typeof fakeWeatherSource>[0]>
  complete?: Parameters<typeof fakeCompleter>[0]
  lightPollution?: NonNullable<Parameters<typeof fakeAtlasSource>[0]>['lightPollution']
  lpTile?: NonNullable<Parameters<typeof fakeAtlasSource>[0]>['tile']
  skyglow?: NonNullable<Parameters<typeof fakeAtlasSource>[0]>['skyglow']
  horizon?: Parameters<typeof fakeTerrainSource>[0]
  cities?: Parameters<typeof fakeGeocoder>[0]
}

/** The whole app over the astro fakes: a request goes through the guard, the router and the real use cases. */
function build(over: Overrides = {}) {
  const weather = fakeWeatherSource(over.fetchUpstreams)
  const completer = fakeCompleter(
    over.complete ?? (() => 'Saturday 22:35 — core 11°, moon 13%, low cloud 5%.'),
  )
  const atlas = fakeAtlasSource({
    ...(over.lightPollution ? { lightPollution: over.lightPollution } : {}),
    ...(over.lpTile ? { tile: over.lpTile } : {}),
    ...(over.skyglow ? { skyglow: over.skyglow } : {}),
  })
  const terrain = fakeTerrainSource(over.horizon)
  const geocoder = fakeGeocoder(over.cities)
  const app = createApp(
    fakeDeps({
      clock: over.now ?? (() => AUGUST),
      astro: fakeAstroSources({ weather, atlas, terrain, geocoder, complete: completer }),
    }),
  )
  const calls = {
    get upstreams() {
      return weather.calls.length
    },
    get complete() {
      return completer.calls.length
    },
    geocode: geocoder.calls,
    lightPollution: atlas.calls.lightPollution,
    lpTile: atlas.calls.tile,
    skyglow: atlas.calls.skyglow,
    horizon: terrain.calls,
  }
  return { app, calls }
}

/** Just enough of Elysia to drive it — its full generic type is unusable as an annotation. */
type TestApp = { handle: (request: Request) => Promise<Response> }

/**
 * `body` is deliberately `any`: these tests assert against decoded JSON, and the
 * response contract is already pinned by the Zod response schema on the route.
 * Re-declaring that shape here would only create a second copy to keep in sync.
 */
async function get(
  app: TestApp,
  path: string,
  auth = true,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<{ status: number; body: any }> {
  const headers = auth ? { Authorization: `Bearer ${SECRET}` } : {}
  const res = await app.handle(new Request(`http://localhost${path}`, { headers }))
  // Error responses are `z.string()` and come back as text/plain, so parse
  // defensively rather than assuming JSON.
  const text = await res.text()
  try {
    return { status: res.status, body: JSON.parse(text) }
  } catch {
    return { status: res.status, body: text }
  }
}

// A real fetch would reach a live upstream: any attempt fails the case that made it.
const realFetch = globalThis.fetch
beforeEach(() => {
  globalThis.fetch = (() => {
    throw new Error('the astro route tests make no network call: a port is missing a fake')
  }) as unknown as typeof fetch
})
afterEach(() => {
  globalThis.fetch = realFetch
})

describe('GET /astro/sites', () => {
  it('lists every candidate site with its measured sky', async () => {
    const { app } = build()
    const { status, body } = await get(app, '/astro/sites')
    expect(status).toBe(200)
    expect(body.total).toBe(body.data.length)
    expect(body.data.length).toBeGreaterThanOrEqual(4)
    // Provenance travels with the constants: a caller has to be able to tell
    // which atlas vintage `trend10yPercent` runs to, and how stale these are.
    expect(body.measurement).toEqual({ ...ASTRO_SITE_MEASUREMENTS })
    const ids = body.data.map((site: { id: string }) => site.id)
    expect(ids).toContain('munich')
    expect(ids).toContain('alpenvorland')
    for (const site of body.data) {
      expect(site.mpsas).toBeGreaterThan(15)
      expect(site.coreDirectionMpsas).toBeGreaterThan(15)
      // The core direction is always brighter than the zenith — the dome sits
      // near the horizon, which is exactly where the core is.
      expect(site.coreDirectionMpsas).toBeLessThan(site.mpsas)
      expect(site.domePenaltyMag).toBeGreaterThan(0)
      expect(site.southHorizonDeg).toBeGreaterThanOrEqual(0)
      expect(typeof site.zone).toBe('string')
      expect(typeof site.note).toBe('string')
    }
  })

  it('requires a bearer token', async () => {
    const { app } = build()
    expect((await get(app, '/astro/sites', false)).status).toBe(401)
  })
})

describe('GET /astro/window — location resolution', () => {
  it('defaults to Munich', async () => {
    const { app } = build()
    const { status, body } = await get(app, '/astro/window')
    expect(status).toBe(200)
    expect(body.location.siteId).toBe('munich')
    expect(body.location.coreDirectionMpsas).toBe(17.31)
    expect(body.location.domePenaltyMag).toBe(1.09)
    expect(body.location.darknessSource).toBe('site')
    expect(body.nights).toHaveLength(10)
  })

  it('uses a named site’s coordinates and measured darkness', async () => {
    const { app } = build()
    const { body } = await get(app, '/astro/window?site=alpenvorland&nights=3')
    expect(body.location.siteId).toBe('alpenvorland')
    expect(body.location.coreDirectionMpsas).toBe(19.7)
    expect(body.location.lat).toBeCloseTo(47.8167, 3)
    expect(body.nights).toHaveLength(3)
  })

  it('404s on an unknown site rather than silently falling back', async () => {
    const { app } = build()
    const { status, body } = await get(app, '/astro/window?site=atlantis')
    expect(status).toBe(404)
    expect(String(body)).toContain('atlantis')
  })

  it('infers core-direction darkness from the nearest site for a raw lat/lon', async () => {
    const { app } = build()
    const { body } = await get(app, '/astro/window?lat=47.60&lon=11.33&nights=1')
    expect(body.location.siteId).toBeNull()
    expect(body.location.darknessSource).toBe('nearest-site')
    expect(body.location.coreDirectionMpsas).toBe(19.98)
    expect(body.location.domePenaltyMag).toBe(1.03)
    expect(body.location.nearestSiteId).toBe('walchensee')
    expect(body.location.nearestSiteKm).toBeLessThan(5)
  })

  it('reports darkness as unknown beyond the inference radius, and drops coverage', async () => {
    const { app } = build()
    // Tenerife: nothing in the site table says anything about this sky.
    const { body } = await get(app, '/astro/window?lat=28.27&lon=-16.61&nights=1')
    expect(body.location.coreDirectionMpsas).toBeNull()
    expect(body.location.domePenaltyMag).toBeNull()
    expect(body.location.darknessSource).toBe('unknown')
    const factor = body.nights[0].factors.find((f: { id: string }) => f.id === 'core-darkness')
    expect(factor.value).toBeNull()
    expect(body.nights[0].coverage).toBeLessThan(1)
  })

  it('lets an explicit coreMpsas override the inference', async () => {
    const { app } = build()
    const { body } = await get(app, '/astro/window?lat=47.60&lon=11.33&coreMpsas=21.2&nights=1')
    expect(body.location.coreDirectionMpsas).toBe(21.2)
    // An overridden brightness has no measured zenith to be a penalty against.
    expect(body.location.domePenaltyMag).toBeNull()
    expect(body.location.darknessSource).toBe('query')
  })
})

describe('GET /astro/window — the verdict', () => {
  it('recommends the first hour of darkness on a clear August night', async () => {
    const { app } = build()
    const { body } = await get(app, '/astro/window?site=alpenvorland&nights=5')
    expect(body.bestWindow).not.toBeNull()
    expect(['excellent', 'good']).toContain(body.verdict)
    expect(body.score).toBeGreaterThan(60)
    expect(body.killers).toEqual([])
    // The core transits before dark in mid-August, so the window opens with it.
    expect(body.bestWindow.peakTime).toBe(body.bestWindow.start)
    expect(body.bestWindow.peakCoreAltitude).toBeGreaterThan(8)
  })

  it('starts the range tonight, in the location’s own timezone', async () => {
    const { app } = build()
    const { body } = await get(app, '/astro/window?nights=3')
    expect(body.nights[0].date).toBe('2026-08-15')
    expect(body.nights[1].date).toBe('2026-08-16')
    expect(body.nights[2].date).toBe('2026-08-17')
  })

  it('headlines the BEST night in the range, not tonight', async () => {
    const { app } = build()
    const { body } = await get(app, '/astro/window?site=alpenvorland&nights=10')
    const best = body.nights.reduce(
      (top: { score: number }, night: { score: number }) => (night.score > top.score ? night : top),
      body.nights[0],
    )
    expect(body.score).toBe(best.score)
    expect(body.verdict).toBe(best.verdict)
  })

  it('gates a December range out, with a named reason and a zero score', async () => {
    const { app } = build({ now: () => DECEMBER })
    const { body } = await get(app, '/astro/window?nights=5')
    expect(body.verdict).toBe('out')
    expect(body.score).toBe(0)
    expect(body.bestWindow).toBeNull()
    expect(body.killers.length).toBeGreaterThan(0)
    expect(body.killers.map((k: { id: string }) => k.id)).toContain('core-altitude')
    for (const night of body.nights) {
      expect(night.verdict).toBe('out')
      expect(night.window).toBeNull()
    }
  })

  it('averages a gated night’s cloud over its dark stretch, not the daylight hours', async () => {
    const cloud: CloudSeries = new Map()
    const start = Date.parse('2026-12-14T00:00:00Z')
    for (let i = 0; i < 24 * 8; i++) {
      const hour = new Date(start + i * 3_600_000).getUTCHours()
      const day = hour >= 6 && hour <= 14
      cloud.set(start + i * 3_600_000, { low: day ? 80 : 20, mid: 0, high: 0 })
    }
    const { app } = build({
      now: () => DECEMBER,
      fetchUpstreams: async () => upstreams({ cloud }),
    })
    const { body } = await get(app, '/astro/window?nights=3')
    for (const night of body.nights) {
      expect(night.window).toBeNull()
      expect(night.weather.cloudLow).toBe(20)
    }
  })

  it('carries the full factor breakdown per night', async () => {
    const { app } = build()
    const { body } = await get(app, '/astro/window?site=alpenvorland&nights=1')
    const ids = body.nights[0].factors.map((f: { id: string }) => f.id)
    expect(ids).toEqual([
      'cloud-low',
      'transparency',
      'cloud-mid',
      'core-clearance',
      'core-darkness',
      'cloud-high',
    ])
    expect(ids).not.toContain('seeing')
    expect(body.nights[0].coverage).toBe(1)
  })

  it('drops coverage instead of the score when an upstream is missing', async () => {
    const { app } = build({
      fetchUpstreams: async () => ({
        cloud: new Map(),
        transparency: new Map(),
        health: { dwdIcon: false, globalForecast: false, sevenTimer: false },
      }),
    })
    const { body } = await get(app, '/astro/window?site=alpenvorland&nights=1')
    expect(body.sources).toEqual({ dwdIcon: false, globalForecast: false, sevenTimer: false })
    expect(body.nights[0].coverage).toBeLessThan(1)
    expect(body.nights[0].weather.cloudLow).toBeNull()
    expect(body.nights[0].weather.transparency).toBeNull()
  })

  it('fetches the upstreams exactly once for the whole range', async () => {
    const { app, calls } = build()
    await get(app, '/astro/window?nights=10')
    expect(calls.upstreams).toBe(1)
  })

  it('surfaces the committed skyline and terrain fields for a named site', async () => {
    const { app } = build()
    const { body } = await get(app, '/astro/window?site=alpenvorland&nights=1')
    expect(body.location.southHorizonDeg).toBe(3.8)
    expect(body.nights[0].peakCoreClearanceDeg).toBeGreaterThan(0)
    expect(body.nights[0].coreGateDeg).toBeGreaterThanOrEqual(8)
    expect(body.detail.hourly.length).toBeGreaterThan(0)
    for (const point of body.detail.hourly) {
      expect(typeof point.moonBehindTerrain).toBe('boolean')
      expect(point.coreClearance === null || typeof point.coreClearance === 'number').toBe(true)
    }
  })

  it('reports the core-gate reading on the same predicate the gate uses', async () => {
    for (const now of [AUGUST, DECEMBER]) {
      for (const query of ['site=alpenvorland', 'lat=47.60&lon=11.33']) {
        const { app } = build({ now: () => now })
        const { body } = await get(app, `/astro/window?${query}&nights=14`)
        for (const night of body.nights) {
          const coreKiller = night.killers.some((k: { id: string }) => k.id === 'core-altitude')
          expect(night.gateCoreAltitude).not.toBeNull()
          expect(night.coreGateDeg).toBeGreaterThanOrEqual(8)
          expect(Number.isNaN(Date.parse(night.gateSampleTime))).toBe(false)
          if (coreKiller) {
            expect(['ridge', 'floor']).toContain(
              night.killers.find((k: { id: string }) => k.id === 'core-altitude').cause,
            )
            expect(night.gateCoreAltitude).toBeLessThanOrEqual(night.coreGateDeg)
          } else if (night.darkMinutes > 0) {
            expect(night.gateCoreAltitude).toBeGreaterThan(night.coreGateDeg)
          }
        }
      }
    }
  })

  it('has null gate fields with no astronomical night, and names the best date', async () => {
    const { app } = build({ now: () => new Date('2026-06-21T12:00:00Z') })
    const { body } = await get(app, '/astro/window?lat=65&lon=11&nights=3')
    for (const night of body.nights) {
      expect(night.darkMinutes).toBe(0)
      expect(night.gateCoreAltitude).toBeNull()
      expect(night.coreGateDeg).toBeNull()
      expect(night.gateSampleTime).toBeNull()
    }
    expect(body.bestDate).toBe(body.nights[0].date)
    expect(body.moonMaxIllumination).toBe(0.25)
    expect(body.cloudRuinsAt).toEqual(CLOUD_RUINS_AT)
    expect(body.cloudRuinsAt).toEqual({ low: 55, mid: 80, high: 100 })
  })

  it('has no committed skyline for a raw lat/lon, even one near a known site', async () => {
    const { app } = build()
    const { body } = await get(app, '/astro/window?lat=47.60&lon=11.33&nights=1')
    expect(body.location.siteId).toBeNull()
    expect(body.location.southHorizonDeg).toBeNull()
    expect(body.nights[0].peakCoreClearanceDeg).toBeNull()
    // No skyline: the gate is the flat atmospheric floor.
    expect(body.nights[0].coreGateDeg).toBe(8)
    for (const point of body.detail.hourly) {
      expect(point.coreClearance).toBeNull()
      expect(point.moonBehindTerrain).toBe(false)
    }
  })
})

describe('GET /astro/window — hourly detail', () => {
  it('defaults to the best night and steps at 30 minutes', async () => {
    const { app } = build()
    const { body } = await get(app, '/astro/window?site=alpenvorland&nights=5')
    expect(body.detail.date).toBe(body.bestWindow.date)
    expect(body.detail.hourly.length).toBeGreaterThan(10)
    const first = new Date(body.detail.hourly[0].time).getTime()
    const second = new Date(body.detail.hourly[1].time).getTime()
    expect(second - first).toBe(30 * 60_000)
  })

  it('honours an explicit detailDate', async () => {
    const { app } = build()
    const { body } = await get(app, '/astro/window?nights=5&detailDate=2026-08-18')
    expect(body.detail.date).toBe('2026-08-18')
  })

  it('omits broad daylight', async () => {
    const { app } = build()
    const { body } = await get(app, '/astro/window?nights=1')
    for (const point of body.detail.hourly) {
      expect(point.sunAltitude).toBeLessThanOrEqual(5)
    }
  })

  it('carries cloud alongside the geometry so one series can be charted against the other', async () => {
    const { app } = build()
    const { body } = await get(app, '/astro/window?nights=1')
    const point = body.detail.hourly[0]
    expect(point.cloudLow).toBe(5)
    expect(point.cloudMid).toBe(10)
    expect(point.cloudHigh).toBe(20)
    expect(typeof point.coreAltitude).toBe('number')
    expect(typeof point.astroDark).toBe('boolean')
  })
})

describe('GET /astro/window — the model is an enhancement, never a dependency', () => {
  it('returns the generated sentence when the model answers', async () => {
    const { app } = build()
    const { body } = await get(app, '/astro/window?nights=3')
    expect(body.summary).toContain('core 11')
  })

  it('still serves the full verdict when the model throws', async () => {
    const { app } = build({
      complete: async () => {
        throw new Error('upstream 503')
      },
    })
    const { status, body } = await get(app, '/astro/window?site=alpenvorland&nights=3')
    expect(status).toBe(200)
    expect(body.summary).toBeNull()
    expect(body.bestWindow).not.toBeNull()
    expect(body.score).toBeGreaterThan(0)
  })

  it('treats an empty completion as no sentence rather than an empty one', async () => {
    const { app } = build({ complete: async () => '   ' })
    const { body } = await get(app, '/astro/window?nights=1')
    expect(body.summary).toBeNull()
  })

  it('does not call the model at all when summary=false', async () => {
    const { app, calls } = build()
    const { body } = await get(app, '/astro/window?nights=3&summary=false')
    expect(calls.complete).toBe(0)
    expect(body.summary).toBeNull()
  })

  it('reuses a sentence while the verdict is unchanged', async () => {
    const { app, calls } = build()
    await get(app, '/astro/window?nights=3')
    await get(app, '/astro/window?nights=3')
    expect(calls.complete).toBe(1)
  })

  it('regenerates when the verdict moves', async () => {
    const { app, calls } = build()
    await get(app, '/astro/window?site=munich&nights=3')
    await get(app, '/astro/window?site=alpenvorland&nights=3')
    expect(calls.complete).toBe(2)
  })
})

describe('GET /astro/window — contract details', () => {
  it('always credits the upstreams', async () => {
    const { app } = build()
    const { body } = await get(app, '/astro/window?nights=1')
    expect(body.attribution).toContain('Open-Meteo')
    expect(body.attribution).toContain('7Timer')
  })

  it('serialises every instant as ISO 8601 UTC plus a local HH:MM', async () => {
    const { app } = build()
    const { body } = await get(app, '/astro/window?site=alpenvorland&nights=1')
    const night = body.nights[0]
    expect(night.darkStart).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/)
    expect(night.localTransit).toMatch(/^\d{2}:\d{2}$/)
    expect(night.window.localStart).toMatch(/^\d{2}:\d{2}$/)
  })

  it('rejects an out-of-range nights value', async () => {
    const { app } = build()
    expect((await get(app, '/astro/window?nights=99')).status).toBe(422)
    expect((await get(app, '/astro/window?nights=0')).status).toBe(422)
  })

  it('rejects a malformed detailDate', async () => {
    const { app } = build()
    expect((await get(app, '/astro/window?detailDate=15-08-2026')).status).toBe(422)
  })

  it('requires a bearer token', async () => {
    const { app } = build()
    expect((await get(app, '/astro/window', false)).status).toBe(401)
  })
})

describe('GET /astro/light-pollution', () => {
  it('rounds the atlas values and credits the source', async () => {
    const { app } = build()
    const { status, body } = await get(app, '/astro/light-pollution')

    expect(status).toBe(200)
    expect(body).toMatchObject({
      siteId: 'munich',
      year: 2025,
      lpi: 25.494,
      mpsas: 18.44,
      zone: '6b',
      trend10yPercent: 8.1,
      source: 'Light Pollution Atlas 2025, David J. Lorenz',
    })
    expect(body.attribution).toContain('David J. Lorenz')
  })

  it('resolves site over lat/lon over the default', async () => {
    const { app, calls } = build()

    await get(app, '/astro/light-pollution?site=walchensee')
    await get(app, '/astro/light-pollution?lat=19.82&lon=-155.47')
    await get(app, '/astro/light-pollution')

    expect(calls.lightPollution.map((call) => [call.lat, call.lon])).toEqual([
      [47.6, 11.33],
      [19.82, -155.47],
      [48.1374, 11.5755],
    ])
    const raw = await get(app, '/astro/light-pollution?lat=19.82&lon=-155.47')
    expect(raw.body.siteId).toBeNull()
  })

  it('passes the requested atlas vintage through as a number', async () => {
    const { app, calls } = build()
    await get(app, '/astro/light-pollution?year=2016')
    expect(calls.lightPollution.at(-1)?.year).toBe(2016)
  })

  it('rejects a vintage the atlas never published', async () => {
    const { app } = build()
    expect((await get(app, '/astro/light-pollution?year=2019')).status).toBe(422)
  })

  it('serves null rather than a zero when the trend is unmeasurable', async () => {
    const { app } = build({
      lightPollution: async () => lightPollutionPoint({ trend10yPercent: null }),
    })
    expect((await get(app, '/astro/light-pollution')).body.trend10yPercent).toBeNull()
  })

  it('404s on an unknown site rather than silently falling back', async () => {
    const { app, calls } = build()
    const { status, body } = await get(app, '/astro/light-pollution?site=nowhere')
    expect(status).toBe(404)
    expect(body).toContain('nowhere')
    expect(calls.lightPollution).toHaveLength(0)
  })

  it('422s on lat without lon rather than silently answering for Munich', async () => {
    const { app, calls } = build()
    const { status, body } = await get(app, '/astro/light-pollution?lat=48.1')
    expect(status).toBe(422)
    expect(body).toContain('lat and lon')
    expect(calls.lightPollution).toHaveLength(0)
  })

  it('422s on lon without lat', async () => {
    const { app, calls } = build()
    const { status } = await get(app, '/astro/light-pollution?lon=11.5')
    expect(status).toBe(422)
    expect(calls.lightPollution).toHaveLength(0)
  })

  it('502s when the atlas is unreachable — there is nothing to degrade to', async () => {
    const { app } = build({ lightPollution: async () => null })
    const { status, body } = await get(app, '/astro/light-pollution')
    expect(status).toBe(502)
    expect(body).toContain('Light Pollution Atlas')
  })

  it('requires a bearer token', async () => {
    const { app } = build()
    expect((await get(app, '/astro/light-pollution', false)).status).toBe(401)
  })
})

describe('GET /astro/skyglow', () => {
  it('hands the atlas the core peak the ephemeris found for tonight', async () => {
    const { app, calls } = build()
    const { status, body } = await get(app, '/astro/skyglow?site=walchensee')

    expect(status).toBe(200)
    const call = calls.skyglow.at(0)
    // August at 47.6°N: the core peaks a little over 13°, due south.
    expect(call?.coreAltitudeDeg).toBeGreaterThan(12)
    expect(call?.coreAltitudeDeg).toBeLessThan(15)
    expect(call?.coreAzimuthDeg).toBeGreaterThan(170)
    expect(call?.coreAzimuthDeg).toBeLessThan(190)
    // Defaulted to today in the site's own timezone, and reported as UTC.
    expect(body.coreTime).toMatch(/^2026-08-1[56]T\d{2}:\d{2}:\d{2}/)
  })

  it('honours an explicit date', async () => {
    const { app, calls } = build()
    await get(app, '/astro/skyglow?site=walchensee&date=2026-07-15')
    expect(calls.skyglow.at(0)?.coreAltitudeDeg).toBeCloseTo(13.45, 1)
  })

  it('rounds the rose and echoes the kernel so a result is reproducible', async () => {
    const { app } = build()
    const { body } = await get(app, '/astro/skyglow?site=walchensee')

    expect(body.zenith).toMatchObject({ lpi: 0.511, mpsas: 21.55, zone: '3a' })
    expect(body.core).toMatchObject({
      azimuthDeg: 180.7,
      altitudeDeg: 13.5,
      mpsas: 19.98,
      domePenaltyMag: 1.03,
    })
    expect(body.profile.dominant).toMatchObject({ azimuthDeg: 15, compass: 'NNE', mpsas: 19.83 })
    expect(body.profile.mpsas[0]?.[0]).toBe(21.44)
    expect(body.model).toEqual({ ...SKYGLOW_MODEL })
  })

  it('rejects a malformed date', async () => {
    const { app } = build()
    expect((await get(app, '/astro/skyglow?date=15-07-2026')).status).toBe(422)
  })

  it('refuses to measure a direction that is under the ground', async () => {
    // Tromsø: the core's -29° declination never clears the horizon above ~61°N,
    // and the scattering kernel is only defined above it.
    const { app, calls } = build()
    const { status, body } = await get(app, '/astro/skyglow?lat=69.65&lon=18.96')

    expect(status).toBe(422)
    expect(body).toContain('below the horizon')
    expect(calls.skyglow).toHaveLength(0)
  })

  it('404s on an unknown site', async () => {
    const { app } = build()
    expect((await get(app, '/astro/skyglow?site=nowhere')).status).toBe(404)
  })

  it('422s on lat without lon rather than silently answering for Munich', async () => {
    const { app, calls } = build()
    const { status, body } = await get(app, '/astro/skyglow?lat=48.1')
    expect(status).toBe(422)
    expect(body).toContain('lat and lon')
    expect(calls.skyglow).toHaveLength(0)
  })

  it('422s on lon without lat', async () => {
    const { app, calls } = build()
    const { status } = await get(app, '/astro/skyglow?lon=11.5')
    expect(status).toBe(422)
    expect(calls.skyglow).toHaveLength(0)
  })

  it('502s when the atlas is unreachable', async () => {
    const { app } = build({ skyglow: async () => null })
    expect((await get(app, '/astro/skyglow')).status).toBe(502)
  })

  it('requires a bearer token', async () => {
    const { app } = build()
    expect((await get(app, '/astro/skyglow', false)).status).toBe(401)
  })
})

describe('GET /astro/horizon', () => {
  /** The JSON `get` helper discards response headers — needed here for Cache-Control/ETag. */
  async function rawHeaders(app: TestApp, path: string, headers: Record<string, string> = {}) {
    return app.handle(
      new Request(`http://localhost${path}`, {
        headers: { Authorization: `Bearer ${SECRET}`, ...headers },
      }),
    )
  }

  it('returns the profile plus the model constants a client needs to render it honestly', async () => {
    const { app, calls } = build()
    const { status, body } = await get(app, '/astro/horizon?lat=48.1374&lon=11.5755')

    expect(status).toBe(200)
    expect(calls.horizon).toEqual([{ lat: 48.1374, lon: 11.5755 }])
    expect(body.lat).toBe(48.1374)
    expect(body.lon).toBe(11.5755)
    expect(body.elevationM).toBe(525)
    expect(body.profile).toHaveLength(2)
    expect(body.profile[0]).toEqual({
      azimuthDeg: 0,
      altitudeDeg: -0.12,
      rangeM: 600,
      summitM: 520,
      nearAltitudeDeg: -0.05,
    })
    expect(body.south).toEqual({ maxDeg: 1.02, meanDeg: 0.7 })
    expect(body.tilesRequested).toBe(96)
    expect(body.tilesResolved).toBe(96)
    expect(body.complete).toBe(true)
    // The model constants are echoed, not left for the client to hard-code.
    expect(body.demZoom).toBe(HORIZON_DEM_ZOOM)
    expect(body.rangeM).toBe(HORIZON_RANGE_M)
    expect(body.stepM).toBe(HORIZON_STEP_M)
    expect(body.nearFieldM).toBe(NEAR_FIELD_M)
    expect(body.refractionK).toBe(REFRACTION_K)
    expect(body.azimuthStepDeg).toBe(HORIZON_AZIMUTH_STEP_DEG)
    expect(body.southArc).toEqual({ fromDeg: SOUTH_ARC.fromDeg, toDeg: SOUTH_ARC.toDeg })
  })

  it('reports a missing far-band summit as null rather than a dropped NaN', async () => {
    const { app } = build({
      horizon: async (input) =>
        horizonResult({
          lat: input.lat,
          lon: input.lon,
          profile: {
            elevationM: 525,
            points: [
              {
                azimuthDeg: 0,
                altitudeDeg: -90,
                rangeM: 0,
                summitM: Number.NaN,
                nearAltitudeDeg: -90,
              },
            ],
          },
        }),
    })
    const { body } = await get(app, '/astro/horizon?lat=48.1374&lon=11.5755')
    expect(body.profile[0].summitM).toBeNull()
  })

  it('422s when lat is out of range', async () => {
    const { app, calls } = build()
    expect((await get(app, '/astro/horizon?lat=999&lon=11.5755')).status).toBe(422)
    expect(calls.horizon).toHaveLength(0)
  })

  it('422s when lon is out of range', async () => {
    const { app, calls } = build()
    expect((await get(app, '/astro/horizon?lat=48.1374&lon=999')).status).toBe(422)
    expect(calls.horizon).toHaveLength(0)
  })

  it('422s when lat is missing — both are required, there is no site fallback', async () => {
    const { app, calls } = build()
    expect((await get(app, '/astro/horizon?lon=11.5755')).status).toBe(422)
    expect(calls.horizon).toHaveLength(0)
  })

  it('422s when lon is missing', async () => {
    const { app, calls } = build()
    expect((await get(app, '/astro/horizon?lat=48.1374')).status).toBe(422)
    expect(calls.horizon).toHaveLength(0)
  })

  it('422s when the march would enumerate more DEM tiles than the ceiling allows', async () => {
    /*
     * The tile box grows as 1/cos(lat)², so a fraction of a degree from the pole
     * it names over a hundred million tiles. 422 rather than 502 — the
     * coordinate is the problem and no retry helps — and the client must never
     * be reached, because the cost is the enumeration itself.
     */
    const { app, calls } = build()
    const { status, body } = await get(app, '/astro/horizon?lat=89.99&lon=11')
    expect(status).toBe(422)
    expect(body).toContain(String(MAX_HORIZON_TILES))
    expect(calls.horizon).toHaveLength(0)
  })

  it('accepts a coordinate near the antimeridian, where the tile box wraps', async () => {
    const { app, calls } = build()
    expect((await get(app, '/astro/horizon?lat=48&lon=179.9')).status).toBe(200)
    expect(calls.horizon).toEqual([{ lat: 48, lon: 179.9 }])
  })

  it('502s when the DEM is unreachable, or the coordinate’s own tile is missing', async () => {
    const { app } = build({ horizon: async () => null })
    expect((await get(app, '/astro/horizon?lat=48.1374&lon=11.5755')).status).toBe(502)
  })

  it('answers exactly the body openapi.json documents, with or without a summit', async () => {
    // The route sends a raw `Response`, so nothing validates it at run time: parsing strips unknown
    // keys at every depth, and equality then proves the documented schema is the whole body.
    const measured = horizonResult()
    const noFarData = {
      ...measured,
      complete: false,
      profile: {
        ...measured.profile,
        points: measured.profile.points.map((point) => ({
          ...point,
          summitM: Number.NEGATIVE_INFINITY,
        })),
      },
    }
    for (const result of [measured, noFarData]) {
      const { app } = build({ horizon: async () => result })
      const { body } = await get(app, '/astro/horizon?lat=48.1374&lon=11.5755')
      expect(HorizonResponseSchema.parse(body)).toEqual(body)
    }
  })

  it('caches a complete profile hard and PRIVATELY, with a strong ETag', async () => {
    const { app } = build()
    const res = await rawHeaders(app, '/astro/horizon?lat=48.1374&lon=11.5755')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe(
      'private, max-age=2592000, stale-while-revalidate=86400',
    )
    expect(res.headers.get('etag')).toMatch(/^"[0-9a-f]{32}"$/)
  })

  it('refuses to cache a partial profile at all', async () => {
    const { app } = build({
      horizon: async (input) => horizonResult({ lat: input.lat, lon: input.lon, complete: false }),
    })
    const res = await rawHeaders(app, '/astro/horizon?lat=48.1374&lon=11.5755')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('etag')).toBeNull()
  })

  it('answers a matching If-None-Match with a bodiless 304', async () => {
    const { app } = build()
    const path = '/astro/horizon?lat=48.1374&lon=11.5755'
    const etag = (await rawHeaders(app, path)).headers.get('etag') ?? ''
    const res = await rawHeaders(app, path, { 'if-none-match': etag })
    expect(res.status).toBe(304)
    expect(res.headers.get('etag')).toBe(etag)
    expect((await res.arrayBuffer()).byteLength).toBe(0)
  })

  it('still sends the body when the ETag does not match', async () => {
    const { app } = build()
    const res = await rawHeaders(app, '/astro/horizon?lat=48.1374&lon=11.5755', {
      'if-none-match': '"deadbeef"',
    })
    expect(res.status).toBe(200)
    expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(0)
  })

  it('requires a bearer token', async () => {
    const { app } = build()
    expect((await get(app, '/astro/horizon?lat=48.1374&lon=11.5755', false)).status).toBe(401)
  })
})

describe('GET /astro/visibility', () => {
  /** The JSON `get` helper discards response headers — needed here for Cache-Control/ETag. */
  async function rawHeaders(app: TestApp, path: string, headers: Record<string, string> = {}) {
    return app.handle(
      new Request(`http://localhost${path}`, {
        headers: { Authorization: `Bearer ${SECRET}`, ...headers },
      }),
    )
  }

  it('returns the annual budget for a committed site, defaulting the year to now', async () => {
    const { app, calls } = build()
    const walchensee = findSite('walchensee')!
    const { status, body } = await get(app, '/astro/visibility?site=walchensee')

    expect(status).toBe(200)
    expect(body.lat).toBe(walchensee.lat)
    expect(body.lon).toBe(walchensee.lon)
    expect(body.siteId).toBe('walchensee')
    expect(body.year).toBe(2026) // AUGUST is the pinned clock
    expect(body.horizonSource).toBe('site')
    expect(body.horizonComplete).toBeUndefined()
    expect(body.flat.minutes).toBeGreaterThan(0)
    expect(body.flat.byMonth).toHaveLength(12)
    expect(body.terrain.minutes).toBeLessThanOrEqual(body.flat.minutes)
    expect(body.terrainMoon.minutes).toBeGreaterThanOrEqual(body.terrain.minutes)
    expect(body.stepMinutes).toBe(10)
    expect(body.atmosphericFloorDeg).toBe(8)
    // `site` resolves the location itself — the DEM client is never reached.
    expect(calls.horizon).toHaveLength(0)
  })

  it('site wins over lat/lon and skips coordinate resolution entirely', async () => {
    const { app } = build()
    const munich = findSite('munich')!
    const { body } = await get(app, '/astro/visibility?site=munich&lat=1&lon=1')
    expect(body.siteId).toBe('munich')
    expect(body.lat).toBe(munich.lat)
    expect(body.lon).toBe(munich.lon)
  })

  it('404s on an unknown site id', async () => {
    const { app } = build()
    expect((await get(app, '/astro/visibility?site=nope')).status).toBe(404)
  })

  it('uses a committed site’s skyline for a raw lat/lon landing on it exactly', async () => {
    const { app } = build()
    const munich = findSite('munich')!
    const { body } = await get(app, `/astro/visibility?lat=${munich.lat}&lon=${munich.lon}`)
    expect(body.horizonSource).toBe('site')
    expect(body.siteId).toBe('munich')
  })

  it('does not inherit a nearby site’s skyline for a coordinate that misses exactly', async () => {
    const { app, calls } = build()
    const { body } = await get(app, '/astro/visibility?lat=48.1&lon=11.5')
    expect(body.horizonSource).toBe('none')
    expect(body.siteId).toBeNull()
    expect(body.terrain.minutes).toBe(body.flat.minutes)
    expect(calls.horizon).toHaveLength(0)
  })

  it('horizon=none scores flat only, with no DEM fetch', async () => {
    const { app, calls } = build()
    const munich = findSite('munich')!
    const { body } = await get(
      app,
      `/astro/visibility?lat=${munich.lat}&lon=${munich.lon}&horizon=none`,
    )
    expect(body.horizonSource).toBe('none')
    expect(body.terrain.minutes).toBe(body.flat.minutes)
    expect(calls.horizon).toHaveLength(0)
  })

  it('horizon=measure fetches a live profile through the injected horizon dep', async () => {
    const { app, calls } = build()
    const { status, body } = await get(
      app,
      '/astro/visibility?lat=48.1374&lon=11.5755&horizon=measure',
    )
    expect(status).toBe(200)
    expect(calls.horizon).toEqual([{ lat: 48.1374, lon: 11.5755 }])
    expect(body.horizonSource).toBe('measured')
    expect(body.horizonComplete).toBe(true)
  })

  it('answers exactly the body openapi.json documents, from every skyline source', async () => {
    const { app } = build()
    for (const query of [
      'site=walchensee',
      'lat=48.1&lon=11.5&horizon=none',
      'lat=48.1374&lon=11.5755&horizon=measure',
    ]) {
      const { status, body } = await get(app, `/astro/visibility?${query}`)
      expect(status).toBe(200)
      expect(VisibilityResponseSchema.parse(body)).toEqual(body)
    }
  })

  it('502s when horizon=measure and the DEM is unreachable', async () => {
    const { app } = build({ horizon: async () => null })
    const { status } = await get(app, '/astro/visibility?lat=48.1374&lon=11.5755&horizon=measure')
    expect(status).toBe(502)
  })

  it('refuses to cache an incomplete measured profile at all', async () => {
    const { app } = build({
      horizon: async (input) => horizonResult({ lat: input.lat, lon: input.lon, complete: false }),
    })
    const path = '/astro/visibility?lat=48.1374&lon=11.5755&horizon=measure'
    const res = await rawHeaders(app, path)
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('etag')).toBeNull()
    const { body } = await get(app, path)
    expect(body.horizonComplete).toBe(false)
  })

  it('caches a complete answer hard and PRIVATELY when the year is in the URL', async () => {
    const { app } = build()
    const res = await rawHeaders(app, '/astro/visibility?site=walchensee&year=2027')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe(
      'private, max-age=2592000, stale-while-revalidate=86400',
    )
    expect(res.headers.get('etag')).toMatch(/^"[0-9a-f]{32}"$/)
  })

  it('will not cache a clock-defaulted year for 30 days', async () => {
    /*
     * With no `year` the answer is a function of the CURRENT UTC year, which the
     * URL does not carry — so a 30-day `max-age` would keep serving the old
     * year's budget well into January. `no-cache` still stores the body and
     * still gets a 304 off the ETag, so nothing recomputes; it just has to ask.
     */
    const { app } = build()
    const res = await rawHeaders(app, '/astro/visibility?site=walchensee')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('private, no-cache')
    expect(res.headers.get('etag')).toMatch(/^"[0-9a-f]{32}"$/)
  })

  it('answers a matching If-None-Match with a bodiless 304', async () => {
    const { app } = build()
    const path = '/astro/visibility?site=walchensee'
    const etag = (await rawHeaders(app, path)).headers.get('etag') ?? ''
    const res = await rawHeaders(app, path, { 'if-none-match': etag })
    expect(res.status).toBe(304)
    expect(res.headers.get('etag')).toBe(etag)
    expect((await res.arrayBuffer()).byteLength).toBe(0)
  })

  it('422s when lat is given without lon', async () => {
    const { app } = build()
    expect((await get(app, '/astro/visibility?lat=48.1374')).status).toBe(422)
  })

  it('422s when neither site nor a full lat/lon pair is given', async () => {
    const { app } = build()
    expect((await get(app, '/astro/visibility')).status).toBe(422)
  })

  it('422s when year is outside 1900..2100', async () => {
    const { app } = build()
    expect((await get(app, '/astro/visibility?site=walchensee&year=1899')).status).toBe(422)
    expect((await get(app, '/astro/visibility?site=walchensee&year=2101')).status).toBe(422)
  })

  it('accepts an explicit year', async () => {
    const { app } = build()
    const { body } = await get(app, '/astro/visibility?site=walchensee&year=2027')
    expect(body.year).toBe(2027)
  })

  it('requires a bearer token', async () => {
    const { app } = build()
    expect((await get(app, '/astro/visibility?site=walchensee', false)).status).toBe(401)
  })
})

describe('GET /astro/tiles/lp/{year}/{z}/{x}/{y}.png', () => {
  const TILE = '/astro/tiles/lp/2025/8/135/89.png'

  /** The JSON `get` helper is useless here — this route's body is binary. */
  async function raw(app: TestApp, path: string, headers: Record<string, string> = {}) {
    return app.handle(
      new Request(`http://localhost${path}`, {
        headers: { Authorization: `Bearer ${SECRET}`, ...headers },
      }),
    )
  }

  it('serves a PNG, and strips the .png suffix before reaching the client', async () => {
    const { app, calls } = build()
    const res = await raw(app, TILE)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('image/png')
    const bytes = new Uint8Array(await res.arrayBuffer())
    expect([...bytes.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    expect(calls.lpTile).toEqual([{ x: 135, y: 89, z: 8, year: 2025 }])
  })

  it('caches hard and PRIVATELY — the route is bearer-guarded', async () => {
    const { app } = build()
    const res = await raw(app, TILE)
    // `public` is the exact directive RFC 9111 §3.5 requires before a shared
    // cache may store an Authorization-bearing response — i.e. it would let the
    // Cloudflare Tunnel replay this tile to a caller with no token.
    expect(res.headers.get('cache-control')).toBe(
      'private, max-age=2592000, stale-while-revalidate=86400',
    )
    const etag = res.headers.get('etag')
    expect(etag).toMatch(/^"[0-9a-f]{32}"$/)
  })

  it('refuses to let a partially covered render be cached at all', async () => {
    // The client already declines to keep this in-process so the next request
    // re-tries the missing atlas tiles; a 30-day copy downstream would pin the
    // very bytes it refused, and the unresolved region reads 22.00 — "pristine
    // sky" — over whatever city was missing.
    const { app } = build({
      lpTile: async () => lpTileImage({ tilesRequested: 6, tilesResolved: 1 }),
    })
    const res = await raw(app, TILE)
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
  })

  it('caches a fully covered render, including one with no atlas coverage at all', async () => {
    const { app } = build({
      lpTile: async () => lpTileImage({ tilesRequested: 0, tilesResolved: 0 }),
    })
    const res = await raw(app, TILE)
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe(
      'private, max-age=2592000, stale-while-revalidate=86400',
    )
  })

  it('answers a matching If-None-Match with a bodiless 304', async () => {
    const { app } = build()
    const etag = (await raw(app, TILE)).headers.get('etag') ?? ''
    const res = await raw(app, TILE, { 'if-none-match': etag })
    expect(res.status).toBe(304)
    expect(res.headers.get('etag')).toBe(etag)
    expect((await res.arrayBuffer()).byteLength).toBe(0)
  })

  it('still sends the body when the ETag does not match', async () => {
    const { app } = build()
    const res = await raw(app, TILE, { 'if-none-match': '"deadbeef"' })
    expect(res.status).toBe(200)
    expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(0)
  })

  it('422s outside the served z5..z9 range', async () => {
    const { app, calls } = build()
    expect((await raw(app, '/astro/tiles/lp/2025/4/8/5.png')).status).toBe(422)
    expect((await raw(app, '/astro/tiles/lp/2025/10/540/356.png')).status).toBe(422)
    expect(calls.lpTile).toHaveLength(0)
  })

  it('422s on an atlas year that was never published', async () => {
    const { app, calls } = build()
    expect((await raw(app, '/astro/tiles/lp/2019/8/135/89.png')).status).toBe(422)
    expect(calls.lpTile).toHaveLength(0)
  })

  it('422s on an x or y outside 0..2^z-1 rather than serving a wrong tile', async () => {
    const { app, calls } = build()
    expect((await raw(app, '/astro/tiles/lp/2025/8/256/89.png')).status).toBe(422)
    expect((await raw(app, '/astro/tiles/lp/2025/8/135/256.png')).status).toBe(422)
    expect((await raw(app, '/astro/tiles/lp/2025/8/-1/89.png')).status).toBe(422)
    expect(calls.lpTile).toHaveLength(0)
  })

  it('422s when the .png suffix is missing — the tile URL has one shape', async () => {
    const { app } = build()
    expect((await raw(app, '/astro/tiles/lp/2025/8/135/89')).status).toBe(422)
  })

  it('422s every non-canonical spelling of the same tile, so one tile has one URL', async () => {
    const { app, calls } = build()
    // `z.coerce.number()` runs `Number()`, which reads all four of these as 135
    // — four extra URLs a browser and Cloudflare would each cache separately.
    for (const alias of [
      '/astro/tiles/lp/2025/8/0135/89.png', // leading zero
      '/astro/tiles/lp/2025/8/0x87/89.png', // hex
      '/astro/tiles/lp/2025/8/1e2/89.png', // exponent
      '/astro/tiles/lp/2025/8/%20135/89.png', // leading whitespace
      '/astro/tiles/lp/2025/8/135/089.png', // leading zero on the row
      '/astro/tiles/lp/2025/08/135/89.png', // leading zero on the zoom
      '/astro/tiles/lp/2025/8.0/135/89.png', // decimal zoom
    ]) {
      expect((await raw(app, alias)).status).toBe(422)
    }
    expect(calls.lpTile).toHaveLength(0)
  })

  it('502s when the atlas is unreachable', async () => {
    const { app } = build({ lpTile: async () => null })
    expect((await raw(app, TILE)).status).toBe(502)
  })

  it('requires a bearer token — the dashboard passes it via MapLibre transformRequest', async () => {
    const { app } = build()
    const res = await app.handle(new Request(`http://localhost${TILE}`))
    expect(res.status).toBe(401)
  })
})

describe('GET /astro/window — city lookup through the geocoder port', () => {
  const cities = {
    tenerife: {
      lat: 28.2916,
      lon: -16.6291,
      city: 'Tenerife',
      country: 'Spain',
      timezone: 'Atlantic/Canary',
    },
  }

  it('places the window at the geocoded city, in the zone the geocoder names', async () => {
    const { app, calls } = build({ cities })
    const { status, body } = await get(app, '/astro/window?city=Tenerife&nights=2&summary=false')
    expect(status).toBe(200)
    expect(calls.geocode).toEqual(['Tenerife'])
    expect(body.location.name).toBe('Tenerife')
    expect(body.location.timeZone).toBe('Atlantic/Canary')
    expect(body.location.siteId).toBeNull()
  })

  it('404s, naming the city, when the geocoder knows none', async () => {
    const { app, calls } = build()
    const { status, body } = await get(app, '/astro/window?city=Atlantis')
    expect(status).toBe(404)
    expect(body).toBe('Could not geocode "Atlantis".')
    expect(calls.upstreams).toBe(0)
  })
})

describe('the astro routes make no network call', () => {
  it('answers every route from the fakes while fetch throws', async () => {
    const { app } = build()
    const paths = [
      '/astro/window?nights=1',
      '/astro/sites',
      '/astro/light-pollution?site=munich',
      '/astro/skyglow?site=alpenvorland',
      '/astro/horizon?lat=48.1374&lon=11.5755',
      '/astro/visibility?site=munich&year=2026',
      '/astro/tiles/lp/2025/8/135/89.png',
    ]
    const statuses = await Promise.all(paths.map(async (path) => (await get(app, path)).status))
    expect(statuses).toEqual(paths.map(() => 200))
    expect(() => fetch('http://localhost/')).toThrow('make no network call')
  })
})

describe('KillerSchema cause', () => {
  it.each(['ridge', 'floor', 'never-rises'])('accepts the %s cause', (cause) => {
    expect(
      KillerSchema.safeParse({ id: 'core-altitude', label: 'l', reason: 'r', cause }).success,
    ).toBe(true)
  })
  it('accepts a killer without a cause and rejects an unknown one', () => {
    expect(KillerSchema.safeParse({ id: 'moon', label: 'l', reason: 'r' }).success).toBe(true)
    expect(
      KillerSchema.safeParse({ id: 'moon', label: 'l', reason: 'r', cause: 'x' }).success,
    ).toBe(false)
  })
})
