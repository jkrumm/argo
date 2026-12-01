import { cloudAt, transparencyAt, type AstroUpstreams } from '../clients/astro-upstreams.js'
import {
  addDays,
  formatLocalDate,
  formatLocalTime,
  resolveNight,
  type AstroNight,
  type NightSample,
} from '../lib/astro-night.js'
import {
  astroWindowConfig,
  CLOUD_RUINS_AT,
  coreGateReading,
  evaluationSamples,
  MAX_MOON_ILLUMINATION,
  MIN_CORE_ALTITUDE,
  type AstroScoreInput,
} from '../lib/astro-score.js'
import { distanceKm, nearestSite } from '../lib/astro-sites.js'
import { completeSentence, type SentenceCompleter } from '../lib/ai-sentence.js'
import { round1, round3, roundOrNull } from '../lib/rounding.js'
import { scoreWindow, type ScoredWindow } from '../lib/window-score.js'
import type { AstroSources } from '../ports/astro.js'
import { fail, ok } from './astro-outcome.js'
import { resolvePlace, type WindowPlaceQuery } from './astro-places.js'

/**
 * "Is tonight worth going out for?" — for Milky Way nightscapes.
 *
 * The division of labour here is the whole point and must not blur: the
 * altitude, the twilight boundary, the moon and the score are computed
 * deterministically in `lib/astro-*.ts`, and the model is handed the finished
 * verdict and asked only to write one sentence about it. A model that computes
 * an altitude is a bug factory; a model that phrases an already-computed
 * verdict is a nicety that can fail without taking the endpoint with it.
 *
 * Upstream fan-out is flat: one `weather.upstreams` call covers every night
 * in the range (three parallel HTTP calls, all cached for an hour), so a
 * 10-night request is not 10× anything.
 */

/** Open-Meteo and DWD are CC BY 4.0; 7Timer asks for a credit. Returned in every payload. */
const ATTRIBUTION =
  'Cloud data by Open-Meteo.com (CC BY 4.0), model DWD ICON. Atmospheric transparency by 7Timer!. Ephemeris computed locally.'

/** Wire resolution for the hourly detail series. The engine still samples at 5 min. */
const HOURLY_STEP_MINUTES = 30

/**
 * Only emit hourly points from late afternoon onward — the leading hours of the
 * sampling span are broad daylight and carry no information for this question.
 */
const HOURLY_SUN_ALTITUDE_CEILING = 5

/** How long a generated sentence is reused for. Forecasts refresh hourly at best. */
const SUMMARY_TTL_MS = 30 * 60_000

export type WindowQuery = WindowPlaceQuery & {
  nights?: number | undefined
  detailDate?: string | undefined
  /** `'false'` skips the generated sentence and the model call entirely. */
  summary?: 'true' | 'false' | undefined
}

/**
 * Samples the weather is averaged over: the recommended window, or the whole
 * dark stretch when there is no window, or civil darkness when there is no
 * astronomical night at all. The last fallback exists so a gated night still
 * shows cloud in the UI strip rather than a row of dashes.
 */
function weatherSamples(night: AstroNight): NightSample[] {
  const inWindow = evaluationSamples(night)
  if (inWindow.length > 0) return inWindow
  return night.samples.filter((sample) => sample.sunAltitude < -6)
}

function mean(values: number[]): number | null {
  if (values.length === 0) return null
  const total = values.reduce((sum, value) => sum + value, 0)
  return Math.round((total / values.length) * 10) / 10
}

function nightWeather(night: AstroNight, upstreams: AstroUpstreams) {
  const samples = weatherSamples(night)
  const low: number[] = []
  const mid: number[] = []
  const high: number[] = []
  const transparency: number[] = []

  for (const sample of samples) {
    const cloud = cloudAt(upstreams.cloud, sample.time)
    if (cloud?.low !== null && cloud?.low !== undefined) low.push(cloud.low)
    if (cloud?.mid !== null && cloud?.mid !== undefined) mid.push(cloud.mid)
    if (cloud?.high !== null && cloud?.high !== undefined) high.push(cloud.high)
    const band = transparencyAt(upstreams.transparency, sample.time)
    if (band !== null) transparency.push(band)
  }

  return {
    cloudLow: mean(low),
    cloudMid: mean(mid),
    cloudHigh: mean(high),
    transparency: transparency.length === 0 ? null : Math.round(mean(transparency)!),
  }
}

function serializeWindow(night: AstroNight) {
  if (!night.window) return null
  const { timeZone } = night
  return {
    date: night.date,
    start: night.window.start.toISOString(),
    end: night.window.end.toISOString(),
    localStart: formatLocalTime(night.window.start, timeZone),
    localEnd: formatLocalTime(night.window.end, timeZone),
    minutes: night.window.minutes,
    peakTime: night.window.peakTime.toISOString(),
    localPeakTime: formatLocalTime(night.window.peakTime, timeZone),
    peakCoreAltitude: round1(night.window.peakCoreAltitude),
    peakCoreAzimuth: round1(night.window.peakCoreAzimuth),
    maxMoonAltitude: round1(night.window.maxMoonAltitude),
    minCoreClearance: Number.isNaN(night.window.minCoreClearance)
      ? null
      : round1(night.window.minCoreClearance),
  }
}

function serializeNight(
  night: AstroNight,
  scored: ScoredWindow,
  weather: ReturnType<typeof nightWeather>,
) {
  const { timeZone } = night
  const gate = coreGateReading(night)
  return {
    date: night.date,
    verdict: scored.verdict as 'excellent' | 'good' | 'marginal' | 'poor' | 'out',
    score: scored.score,
    coverage: scored.coverage,
    killers: scored.killers,
    factors: scored.factors,
    window: serializeWindow(night),
    darkStart: night.darkStart?.toISOString() ?? null,
    darkEnd: night.darkEnd?.toISOString() ?? null,
    darkMinutes: night.darkMinutes,
    transit: night.transit.toISOString(),
    localTransit: formatLocalTime(night.transit, timeZone),
    maxCoreAltitude: round1(night.maxCoreAltitude),
    gateCoreAltitude: roundOrNull(gate?.altitude ?? null),
    coreGateDeg: roundOrNull(gate?.floor ?? null),
    gateSampleTime: gate?.time.toISOString() ?? null,
    peakCoreClearanceDeg: night.peakCoreClearance === null ? null : round1(night.peakCoreClearance),
    moon: {
      illumination: round3(night.moonIllumination),
      phase: round1(night.moonPhase),
      rise: night.moonRise?.toISOString() ?? null,
      set: night.moonSet?.toISOString() ?? null,
    },
    weather,
  }
}

function serializeHourly(night: AstroNight, upstreams: AstroUpstreams) {
  const stride = Math.max(1, Math.round(HOURLY_STEP_MINUTES / 5))
  const points = []
  for (let i = 0; i < night.samples.length; i += stride) {
    const sample = night.samples[i]!
    if (sample.sunAltitude > HOURLY_SUN_ALTITUDE_CEILING) continue
    const cloud = cloudAt(upstreams.cloud, sample.time)
    points.push({
      time: sample.time.toISOString(),
      localTime: formatLocalTime(sample.time, night.timeZone),
      coreAltitude: round1(sample.coreAltitude),
      coreAzimuth: round1(sample.coreAzimuth),
      sunAltitude: round1(sample.sunAltitude),
      sunAzimuth: round1(sample.sunAzimuth),
      moonAltitude: round1(sample.moonAltitude),
      moonAzimuth: round1(sample.moonAzimuth),
      astroDark: sample.astroDark,
      coreClearance: Number.isNaN(sample.coreClearance) ? null : round1(sample.coreClearance),
      moonBehindTerrain: sample.moonBehindTerrain,
      cloudLow: cloud?.low ?? null,
      cloudMid: cloud?.mid ?? null,
      cloudHigh: cloud?.high ?? null,
    })
  }
  return points
}

type SummaryFacts = {
  placeName: string
  /** Weekday name of the best night — computed here, never by the model. */
  weekday: string
  coreDirectionMpsas: number | null
  best: ReturnType<typeof serializeNight> | null
  bestWindow: ReturnType<typeof serializeWindow>
  nightCount: number
}

type SummaryCache = Map<string, { text: string; expiresAt: number }>

function summaryCacheKey(facts: SummaryFacts): string {
  return [
    facts.placeName,
    facts.nightCount,
    facts.best?.date ?? 'none',
    facts.best?.verdict ?? 'none',
    Math.round(facts.best?.score ?? -1),
    facts.bestWindow?.localStart ?? 'none',
  ].join('|')
}

/**
 * Turn the finished verdict into one sentence.
 *
 * Everything numeric in the prompt is already computed; the model is explicitly
 * forbidden from adding numbers of its own. Failure returns null and the
 * endpoint still serves the full verdict — the sentence is an enhancement, never
 * a dependency, so this swallows rather than propagates.
 */
async function generateSummary(
  cache: SummaryCache,
  facts: SummaryFacts,
  complete: SentenceCompleter,
  now: Date,
): Promise<string | null> {
  const key = summaryCacheKey(facts)
  const cached = cache.get(key)
  if (cached && cached.expiresAt > now.getTime()) return cached.text

  const lines: string[] = [
    facts.coreDirectionMpsas === null
      ? `Location: ${facts.placeName}, sky darkness unknown.`
      : `Location: ${facts.placeName}, sky brightness ${facts.coreDirectionMpsas.toFixed(2)} mag/arcsec² in the core direction.`,
    `Nights evaluated: ${facts.nightCount}.`,
  ]
  if (facts.best && facts.bestWindow) {
    lines.push(
      `Best night: ${facts.weekday} ${facts.best.date}, verdict ${facts.best.verdict}, score ${facts.best.score}/100.`,
      `Window: ${facts.bestWindow.localStart}–${facts.bestWindow.localEnd} local (${facts.bestWindow.minutes} min).`,
      `Galactic core peaks at ${facts.bestWindow.peakCoreAltitude}° at ${facts.bestWindow.localPeakTime}.`,
      `Moon ${Math.round(facts.best.moon.illumination * 100)}% illuminated.`,
      `Cloud: low ${facts.best.weather.cloudLow ?? 'unknown'}%, mid ${facts.best.weather.cloudMid ?? 'unknown'}%, high ${facts.best.weather.cloudHigh ?? 'unknown'}%.`,
    )
  } else {
    lines.push('No night in the range is usable.')
    const reasons = facts.best?.killers.map((killer) => killer.reason) ?? []
    if (reasons.length > 0) lines.push(`Reasons: ${reasons.join('; ')}.`)
  }

  const sentence = await completeSentence(complete, lines.join('\n'), {
    system:
      'You write ONE short sentence for an astrophotography planner — a terse field note, at most 25 words. Use ONLY the facts given: never compute, estimate or invent a number, time or date, and never restate every figure. Lead with the weekday and the window start, then the two or three numbers that actually decide the night. No preamble, no markdown, no list. Example of the register: "Saturday 21:40 — core 12°, moon 8%, low cloud 5% from the Alpenvorland; best window this month."',
    subTool: 'astro-window',
  })
  if (sentence) cache.set(key, { text: sentence, expiresAt: now.getTime() + SUMMARY_TTL_MS })
  return sentence
}

/**
 * The night-photography window use case: place, weather, scoring and the one-sentence summary.
 * The summary cache belongs to the instance, so two apps never share a sentence.
 */
export function createAstroWindow(ports: Pick<AstroSources, 'weather' | 'geocoder' | 'complete'>) {
  /** Cache keyed on the deterministic verdict, so a sentence is regenerated only when the verdict moves. */
  const summaries: SummaryCache = new Map()

  return async function astroWindow(query: WindowQuery, now: Date) {
    const place = await resolvePlace(ports.geocoder, query)
    if (!place) {
      return fail(
        'not-found',
        query.site
          ? `Unknown site "${query.site}". See GET /astro/sites.`
          : `Could not geocode "${query.city}".`,
      )
    }

    const nightCount = query.nights ?? 10
    const firstDate = formatLocalDate(now, place.timeZone)

    // One upstream fetch covers the whole range: three parallel HTTP calls,
    // cached for an hour, regardless of how many nights were asked for.
    const upstreams = await ports.weather.upstreams({
      lat: place.lat,
      lon: place.lon,
      days: nightCount + 1,
    })

    const scoredNights = []
    for (let offset = 0; offset < nightCount; offset++) {
      const date = addDays(firstDate, offset)
      const night = resolveNight({
        observer: { lat: place.lat, lon: place.lon },
        timeZone: place.timeZone,
        date,
        minCoreAltitude: MIN_CORE_ALTITUDE,
        // Only a committed site (`?site=`) carries a measured skyline — a
        // raw lat/lon never fetches a DEM here, scoring stays synchronous
        // and I/O-free, and `GET /astro/horizon` is the async door for that.
        horizonDeg: place.site?.horizonDeg,
      })
      const weather = nightWeather(night, upstreams)
      const input: AstroScoreInput = {
        night,
        cloudLow: weather.cloudLow,
        cloudMid: weather.cloudMid,
        cloudHigh: weather.cloudHigh,
        transparency: weather.transparency,
        coreDirectionMpsas: place.coreDirectionMpsas,
        coreClearanceDeg: night.peakCoreClearance,
      }
      const scored = scoreWindow(astroWindowConfig, input)
      scoredNights.push({ night, scored, serialized: serializeNight(night, scored, weather) })
    }

    // The headline is the best night in the range, not tonight — the whole
    // question is "when should I go", and tonight is frequently the answer
    // only by coincidence.
    const best =
      scoredNights.reduce<(typeof scoredNights)[number] | null>((winner, candidate) => {
        if (!winner) return candidate
        return candidate.scored.score > winner.scored.score ? candidate : winner
      }, null) ?? null

    const detailDate = query.detailDate ?? best?.night.date ?? firstDate
    const detailNight =
      scoredNights.find((entry) => entry.night.date === detailDate) ?? scoredNights[0]

    const bestWindow = best?.night.window ? serializeWindow(best.night) : null
    const summaryWanted = query.summary !== 'false'
    const summary = summaryWanted
      ? await generateSummary(
          summaries,
          {
            placeName: place.name,
            weekday: best
              ? new Intl.DateTimeFormat('en-GB', {
                  timeZone: place.timeZone,
                  weekday: 'long',
                }).format(best.night.transit)
              : '',
            coreDirectionMpsas: place.coreDirectionMpsas,
            best: best?.serialized ?? null,
            bestWindow,
            nightCount,
          },
          ports.complete,
          now,
        )
      : null

    const near = nearestSite(place.lat, place.lon)

    return ok({
      location: {
        lat: place.lat,
        lon: place.lon,
        name: place.name,
        timeZone: place.timeZone,
        coreDirectionMpsas: place.coreDirectionMpsas,
        domePenaltyMag: place.domePenaltyMag,
        southHorizonDeg: place.site?.southHorizonDeg ?? null,
        darknessSource: place.darknessSource,
        siteId: place.site?.id ?? null,
        nearestSiteId: near.id,
        nearestSiteKm: Math.round(distanceKm(place, near)),
      },
      generatedAt: now.toISOString(),
      nights: scoredNights.map((entry) => entry.serialized),
      verdict: (best?.scored.verdict ?? 'out') as
        | 'excellent'
        | 'good'
        | 'marginal'
        | 'poor'
        | 'out',
      score: best?.scored.score ?? 0,
      killers: best?.scored.killers ?? [],
      bestDate: best?.night.date ?? null,
      moonMaxIllumination: MAX_MOON_ILLUMINATION,
      cloudRuinsAt: CLOUD_RUINS_AT,
      bestWindow,
      summary,
      detail: {
        date: detailNight?.night.date ?? firstDate,
        hourly: detailNight ? serializeHourly(detailNight.night, upstreams) : [],
      },
      sources: upstreams.health,
      attribution: ATTRIBUTION,
    })
  }
}
