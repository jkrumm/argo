import type { AstroUpstreams } from '../clients/astro-upstreams.js'
import type { LightPollutionPoint, LpTileImage, SkyglowResult } from '../clients/lorenz-atlas.js'
import type { HorizonResult } from '../clients/terrarium-dem.js'
import type { SentenceCompleter } from '../lib/ai-sentence.js'
import type { ResolvedLocation } from '../lib/geocode.js'
import type { AstroSources, AtlasSource, Geocoder, TerrainSource, WeatherSource } from './astro.js'
import {
  horizonResult,
  lightPollutionPoint,
  lpTileImage,
  skyglowResult,
  upstreams,
} from './astro-fixtures.js'

// In-memory fakes of the astro ports. Each answers from a fixture (or from `respond`) and records the
// inputs it was called with in `calls`; none opens a socket.

type Respond<In, Out> = (input: In) => Out | Promise<Out>

function recording<In, Out>(respond: Respond<In, Out>) {
  const calls: In[] = []
  return {
    calls,
    async call(input: In): Promise<Out> {
      calls.push(input)
      return respond(input)
    },
  }
}

export function fakeWeatherSource(
  respond: Respond<Parameters<WeatherSource['upstreams']>[0], AstroUpstreams> = () => upstreams(),
) {
  const recorder = recording(respond)
  return { calls: recorder.calls, upstreams: recorder.call } satisfies WeatherSource & {
    calls: unknown[]
  }
}

export function fakeAtlasSource(
  respond: {
    lightPollution?: Respond<
      Parameters<AtlasSource['lightPollution']>[0],
      LightPollutionPoint | null
    >
    skyglow?: Respond<Parameters<AtlasSource['skyglow']>[0], SkyglowResult | null>
    tile?: Respond<Parameters<AtlasSource['tile']>[0], LpTileImage | null>
  } = {},
) {
  const lightPollution = recording(
    respond.lightPollution ?? ((input) => lightPollutionPoint({ lat: input.lat, lon: input.lon })),
  )
  const skyglow = recording(
    respond.skyglow ?? ((input) => skyglowResult({ lat: input.lat, lon: input.lon })),
  )
  const tile = recording(respond.tile ?? (() => lpTileImage()))
  return {
    calls: { lightPollution: lightPollution.calls, skyglow: skyglow.calls, tile: tile.calls },
    lightPollution: lightPollution.call,
    skyglow: skyglow.call,
    tile: tile.call,
  } satisfies AtlasSource & { calls: object }
}

export function fakeTerrainSource(
  respond: Respond<Parameters<TerrainSource['horizonProfile']>[0], HorizonResult | null> = (
    input,
  ) => horizonResult({ lat: input.lat, lon: input.lon }),
) {
  const recorder = recording(respond)
  return { calls: recorder.calls, horizonProfile: recorder.call } satisfies TerrainSource & {
    calls: unknown[]
  }
}

/** Knows no city unless `known` names it (lower case). */
export function fakeGeocoder(known: Record<string, ResolvedLocation> = {}) {
  const recorder = recording<string, ResolvedLocation | null>(
    (name) => known[name.trim().toLowerCase()] ?? null,
  )
  return { calls: recorder.calls, city: recorder.call } satisfies Geocoder & { calls: string[] }
}

export function fakeCompleter(respond: () => string | Promise<string> = () => 'A fixed sentence.') {
  const calls: string[] = []
  const complete: SentenceCompleter & { calls: string[] } = Object.assign(
    async (prompt: string) => {
      calls.push(prompt)
      return respond()
    },
    { calls },
  )
  return complete
}

export function fakeAstroSources(overrides: Partial<AstroSources> = {}): AstroSources {
  return {
    weather: fakeWeatherSource(),
    atlas: fakeAtlasSource(),
    terrain: fakeTerrainSource(),
    geocoder: fakeGeocoder(),
    complete: fakeCompleter(),
    ...overrides,
  }
}
