// Garmin Connect Personal API client (https://personal.connectapi.garmin.com). A personal API
// key (GARMIN_API_KEY) is exchanged for a 24 h JWT, cached in memory and re-minted before it
// lapses. The typed SDK under src/generated/garmin is generated from the vendored official spec
// (`bun run gen:garmin`); the token endpoint is not in that spec and is called directly.

import type { ActivityRecord, DailyMetric, GarminSource } from '../ports/garmin.js'
import {
  hasValues,
  jwtExpiryMs,
  mapActivities,
  mapHeartRate,
  mapHrv,
  mapSleep,
  mapUserSummary,
} from '../lib/garmin-mapping.js'
import { tracedFetch } from '../lib/traced-fetch.js'
import type { Logger } from '../ports/deps.js'
import { createClient, createConfig } from '../generated/garmin/client'
import {
  getActivitylistServiceActivitiesSearchActivities,
  getHrvServiceHrvByCalendarDate,
  getSleepServiceSleepDailySleep,
  getUsersummaryServiceUsersummaryDaily,
  getWellnessServiceWellnessDailyHeartRate,
} from '../generated/garmin/sdk.gen'

const BASE_URL = 'https://personal.connectapi.garmin.com'
const TOKEN_URL = `${BASE_URL}/personalapitoken-service/personal-api/personal-api-key/token`
const REQUEST_TIMEOUT_MS = 60_000
const REMINT_WITHIN_MS = 60 * 60 * 1000 // re-mint when the JWT has < 1 h left
const FALLBACK_LIFETIME_MS = 23 * 60 * 60 * 1000 // undecodable JWT: assume 23 h of the 24 h
// The live service answers HTTP 500 once a search window exceeds ~50 results — keep pages small.
const ACTIVITY_PAGE_SIZE = 20
const CALLS_PER_DAY = 4 // usersummary, dailyHeartRate, hrv, dailySleep

/** The key was rejected or no token could be minted — the whole sync must record an error. */
export class GarminAuthError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'GarminAuthError'
  }
}

/**
 * The fetch of the four per-day calls. Garmin answers 5xx now and then, mostly for days it holds no data for;
 * the day stays open and the next sync asks again. `dailyMetrics` reports a window in which every call failed.
 */
// Type-cast: same reason as in `createGarminClient`.
const dailyFetch = ((input: string | URL | Request, init?: RequestInit) =>
  tracedFetch(input, init, {
    toleratedStatus: (status) => status >= 500,
  })) as unknown as typeof fetch

/** Narrows a response to a non-empty body (the client yields `{}` for 204). */
function hasBody<T extends object>(data: T | void | undefined): data is T {
  return typeof data === 'object' && data !== null && Object.keys(data).length > 0
}

function eachDay(from: string, to: string): string[] {
  const start = Date.parse(`${from}T00:00:00Z`)
  const count = Math.round((Date.parse(`${to}T00:00:00Z`) - start) / 86_400_000) + 1
  return Array.from({ length: Math.max(count, 0) }, (_, i) =>
    new Date(start + i * 86_400_000).toISOString().slice(0, 10),
  )
}

/** The real `GarminSource`: one token cache per client, so a test builds its own. */
export function createGarminClient({
  apiKey,
  log,
}: {
  apiKey: string | undefined
  log: Pick<Logger, 'warn'>
}): GarminSource {
  const client = createClient(
    createConfig({
      baseUrl: BASE_URL,
      // Type-cast: same reason as clients/ticktick.ts — tracedFetch lacks lib.dom's static `preconnect`.
      fetch: tracedFetch as unknown as typeof fetch,
    }),
  )

  let cachedToken: { jwt: string; expiresAt: number } | null = null

  async function mintToken(): Promise<string> {
    if (!apiKey) throw new GarminAuthError('GARMIN_API_KEY not configured')

    let res: Response
    try {
      res = await tracedFetch(TOKEN_URL, {
        method: 'POST',
        headers: { Authorization: `ApiKey ${apiKey}` },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    } catch (e) {
      throw new GarminAuthError(`garmin token request failed: ${(e as Error).message}`)
    }
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      throw new GarminAuthError(`garmin token mint → ${res.status}: ${body.slice(0, 200)}`)
    }

    // The body is the raw JWT string, not JSON.
    const jwt = (await res.text()).trim()
    if (!jwt) throw new GarminAuthError('garmin token mint returned an empty body')
    cachedToken = {
      jwt,
      expiresAt: jwtExpiryMs(jwt) ?? Date.now() + FALLBACK_LIFETIME_MS,
    }
    return jwt
  }

  async function getToken(): Promise<string> {
    if (cachedToken && cachedToken.expiresAt - Date.now() >= REMINT_WITHIN_MS)
      return cachedToken.jwt
    return mintToken()
  }

  // `response` is undefined when the transport itself failed (the generated client swallows it into `error`).
  type SdkResult<T> = { data?: T; error?: unknown; response?: Response }

  /**
   * Runs one SDK call with the cached bearer. A 401 drops the token, re-mints once and retries
   * once; a second 401 is an auth failure. Returns undefined for 204 (no data). Any other
   * non-2xx or transport error throws a plain Error (callers treat those as per-call failures).
   */
  async function call<T>(
    label: string,
    run: (headers: { Authorization: string }) => Promise<SdkResult<T>>,
  ): Promise<T | undefined> {
    let result = await run({ Authorization: `Bearer ${await getToken()}` })
    if (result.response?.status === 401) {
      cachedToken = null
      result = await run({ Authorization: `Bearer ${await getToken()}` })
      if (result.response?.status === 401) {
        throw new GarminAuthError(`garmin ${label} → 401 after re-mint`)
      }
    }

    const { response } = result
    if (!response) throw new Error(`garmin ${label} failed: ${String(result.error)}`)
    if (!response.ok) {
      throw new Error(
        `garmin ${label} → ${response.status}: ${JSON.stringify(result.error).slice(0, 200)}`,
      )
    }
    if (response.status === 204) return undefined
    return result.data
  }

  type CallFailedHandler = (date: string) => void

  /** One independent per-day call: a failure logs a warning and yields nothing, auth failures propagate. */
  async function tolerate<T>(
    { date, onCallFailed }: { date: string; onCallFailed?: CallFailedHandler | undefined },
    label: string,
    run: () => Promise<T | undefined>,
  ) {
    try {
      return await run()
    } catch (e) {
      if (e instanceof GarminAuthError) throw e
      log.warn(`garmin: ${label} failed for ${date}`, {
        error: (e as Error).message,
      })
      onCallFailed?.(date)
      return undefined
    }
  }

  async function dailyMetricsForDay(
    date: string,
    onCallFailed?: CallFailedHandler,
  ): Promise<DailyMetric | null> {
    const day = { date, onCallFailed }
    const summary = await tolerate(day, 'usersummary', () =>
      call('usersummary/daily', (headers) =>
        getUsersummaryServiceUsersummaryDaily({
          client,
          fetch: dailyFetch,
          headers,
          query: { calendarDate: date },
        }),
      ),
    )
    const heartRate = await tolerate(day, 'dailyHeartRate', () =>
      call('wellness/dailyHeartRate', (headers) =>
        getWellnessServiceWellnessDailyHeartRate({
          client,
          fetch: dailyFetch,
          headers,
          query: { date },
        }),
      ),
    )
    const hrv = await tolerate(day, 'hrv', () =>
      call('hrv', (headers) =>
        getHrvServiceHrvByCalendarDate({
          client,
          fetch: dailyFetch,
          headers,
          path: { calendarDate: date },
        }),
      ),
    )
    const sleep = await tolerate(day, 'dailySleep', () =>
      call('sleep/dailySleep', (headers) =>
        getSleepServiceSleepDailySleep({
          client,
          fetch: dailyFetch,
          headers,
          query: { date },
        }),
      ),
    )

    // vo2_max stays undefined: the Personal API has no daily max-metrics endpoint, and the
    // upsert preserves an existing non-null value.
    const fields: Omit<DailyMetric, 'date'> = {
      ...(hasBody(summary) ? mapUserSummary(summary) : {}),
      ...(hasBody(heartRate) ? mapHeartRate(heartRate) : {}),
      ...(hasBody(hrv) ? mapHrv(hrv) : {}),
      ...(hasBody(sleep) ? mapSleep(sleep) : {}),
    }
    return hasValues(fields) ? { date, ...fields } : null
  }

  return {
    /** Daily metrics for an inclusive YYYY-MM-DD window, one day at a time (rate limits are unpublished). */
    async dailyMetrics(opts: {
      from: string
      to: string
      /** Called when one of a day's endpoint calls failed, so its row is missing those fields. */
      onCallFailed?: CallFailedHandler
      /** Called when not one call of the window succeeded. */
      onOutage?: (failedCalls: number) => void
    }): Promise<DailyMetric[]> {
      const metrics: DailyMetric[] = []
      const days = eachDay(opts.from, opts.to)
      let failed = 0
      const onCallFailed = (date: string) => {
        failed += 1
        opts.onCallFailed?.(date)
      }
      for (const date of days) {
        const metric = await dailyMetricsForDay(date, onCallFailed)
        if (metric) metrics.push(metric)
      }
      if (failed > 0 && failed === days.length * CALLS_PER_DAY) opts.onOutage?.(failed)
      return metrics
    },

    /** Activities for an inclusive YYYY-MM-DD window, paged until a short page. */
    async activities(opts: { from: string; to: string }): Promise<ActivityRecord[]> {
      const records: ActivityRecord[] = []
      const seenRecords = new Set<number>()
      const seenRaw = new Set<number | undefined>()
      for (let start = 0; ; start += ACTIVITY_PAGE_SIZE) {
        const page = await call('activities/search', (headers) =>
          getActivitylistServiceActivitiesSearchActivities({
            client,
            headers,
            query: {
              startDate: opts.from,
              endDate: opts.to,
              start,
              limit: ACTIVITY_PAGE_SIZE,
            },
          }),
        )
        const rows = Array.isArray(page) ? page : []
        records.push(...mapActivities(rows, seenRecords))

        // A short page is the last one. A full page with no unseen id means the service ignored
        // `start` — stop rather than loop forever.
        const sizeBefore = seenRaw.size
        for (const row of rows) seenRaw.add(row.activityId)
        if (rows.length < ACTIVITY_PAGE_SIZE || seenRaw.size === sizeBefore) break
      }
      return records
    },
  }
}
