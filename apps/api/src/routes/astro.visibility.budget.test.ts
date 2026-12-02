import { describe, expect, it } from 'bun:test'
import { findSite } from '../lib/astro-sites.js'
import { build, blockNetwork, get } from './astro.harness.js'
import { VisibilityResponseSchema } from './astro.js'

blockNetwork()

describe('GET /astro/visibility — the budget', () => {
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
})
