import { afterEach, beforeEach } from 'bun:test'
import { createApp } from '../app.js'
import {
  fakeAstroSources,
  fakeAtlasSource,
  fakeCompleter,
  fakeGeocoder,
  fakeTerrainSource,
  fakeWeatherSource,
} from '../ports/astro-fakes.js'
import { FAKE_API_SECRET, fakeDeps } from '../ports/fakes.js'

// The shared harness of the astro route tests (astro*.test.ts): the app over the fakes, a pinned clock and a
// JSON GET. The route cases are split across files so bun's --parallel=4 can run them side by side.

export const SECRET = FAKE_API_SECRET

/**
 * Every case pins the clock. A route whose answer is literally "tonight" is
 * otherwise a different test every day — and the August/December split is what
 * separates a usable night from a gated one at this latitude.
 */
export const AUGUST = new Date('2026-08-15T12:00:00Z')
export const DECEMBER = new Date('2026-12-15T12:00:00Z')

/** What a case can replace in the fakes: the answer of one port call, or the clock. */
export type Overrides = {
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
export function build(over: Overrides = {}) {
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
export type TestApp = { handle: (request: Request) => Promise<Response> }

/**
 * `body` is deliberately `any`: these tests assert against decoded JSON, and the
 * response contract is already pinned by the Zod response schema on the route.
 * Re-declaring that shape here would only create a second copy to keep in sync.
 */
export async function get(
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

/** A real fetch would reach a live upstream: any attempt fails the case that made it. Call once at the top of a file. */
export function blockNetwork() {
  const realFetch = globalThis.fetch
  beforeEach(() => {
    globalThis.fetch = (() => {
      throw new Error('the astro route tests make no network call: a port is missing a fake')
    }) as unknown as typeof fetch
  })
  afterEach(() => {
    globalThis.fetch = realFetch
  })
}
