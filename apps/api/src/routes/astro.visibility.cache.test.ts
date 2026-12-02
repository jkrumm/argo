import { describe, expect, it } from 'bun:test'
import { horizonResult } from '../ports/astro-fixtures.js'
import { build, blockNetwork, get, SECRET, type TestApp } from './astro.harness.js'

blockNetwork()

describe('GET /astro/visibility — caching and validation', () => {
  /** The JSON `get` helper discards response headers — needed here for Cache-Control/ETag. */
  async function rawHeaders(app: TestApp, path: string, headers: Record<string, string> = {}) {
    return app.handle(
      new Request(`http://localhost${path}`, {
        headers: { Authorization: `Bearer ${SECRET}`, ...headers },
      }),
    )
  }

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
