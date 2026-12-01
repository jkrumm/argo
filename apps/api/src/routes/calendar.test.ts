import { describe, it, expect } from 'bun:test'
import { app } from '../test/app.js'
import { GoogleReauthRequired, refreshAccessToken } from '../clients/google.js'
import type { tracedFetch } from '../lib/traced-fetch.js'
import { createCalendarRoutes } from './calendar.js'

const AUTH = { Authorization: `Bearer ${process.env['API_SECRET'] ?? ''}` }
const get = (query: string, headers: Record<string, string> = AUTH) =>
  app.handle(new Request(`http://localhost/calendar${query}`, { headers }))

describe('GET /calendar', () => {
  it('rejects a missing bearer with 401', async () => {
    expect((await get('', {})).status).toBe(401)
  })

  it('rejects a malformed from with 422', async () => {
    expect((await get('?from=yesterday')).status).toBe(422)
    expect((await get('?from=2026-13-45')).status).toBe(422)
    expect((await get('?from=2026-10-12Tnope')).status).toBe(422)
  })

  it('rejects a date that rolls over and a datetime without an offset', async () => {
    expect((await get('?from=2026-02-31')).status).toBe(422)
    expect((await get('?from=2026-10-12T00:00:00')).status).toBe(422)
    expect((await get('?from=2026-10-12T25:00:00Z')).status).toBe(422)
  })

  it('accepts an explicit offset', async () => {
    expect((await get('?from=2026-10-12T00:00:00%2B02:00')).status).not.toBe(422)
  })

  it('accepts an ISO date and an ISO datetime (validation passes; upstream decides the rest)', async () => {
    expect((await get('?from=2026-10-12')).status).not.toBe(422)
    expect((await get('?from=2026-10-12T00:00:00.000Z&days=7')).status).not.toBe(422)
  })

  it('documents from in the OpenAPI spec', async () => {
    const res = await app.handle(new Request('http://localhost/openapi/json', { headers: AUTH }))
    const spec = (await res.json()) as {
      paths: Record<string, { get?: { parameters?: Array<{ name: string }> } }>
    }
    const names = (spec.paths['/calendar']?.get?.parameters ?? []).map((p) => p.name)
    expect(names).toContain('from')
  })
})

describe('GET /calendar when Google refuses', () => {
  const failing = (error: Error) =>
    createCalendarRoutes({
      listEvents: async () => {
        throw error
      },
    }).handle(new Request('http://localhost/calendar'))

  it('answers a typed 401 when the grant is gone', async () => {
    const res = await failing(new GoogleReauthRequired('Token refresh failed: invalid_grant'))
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'reauth_required', provider: 'google' })
  })

  it('keeps 503 for any other upstream failure', async () => {
    const res = await failing(new Error('Calendar list failed: backend error'))
    expect(res.status).toBe(503)
    expect(await res.text()).toBe('Calendar list failed: backend error')
  })

  it('reads an expired refresh token as reauth required, a Google 5xx not', async () => {
    const tokens = { accessToken: 'a', refreshToken: 'r', expiresAt: 0 }
    const answering = (status: number, body: unknown) =>
      (async () => Response.json(body, { status })) as unknown as typeof tracedFetch
    const expired = answering(400, { error: 'invalid_grant' })
    const outage = answering(503, { error: 'backend_error' })
    await expect(refreshAccessToken(tokens, expired)).rejects.toBeInstanceOf(GoogleReauthRequired)
    await expect(refreshAccessToken(tokens, outage)).rejects.not.toBeInstanceOf(
      GoogleReauthRequired,
    )
  })
})

describe('calendar event schema', () => {
  it('documents isCancelled on both event responses', async () => {
    const res = await app.handle(new Request('http://localhost/openapi/json', { headers: AUTH }))
    const spec = (await res.json()) as {
      paths: Record<string, { get?: { responses?: Record<string, unknown> } }>
    }
    for (const path of ['/calendar', '/m365/calendar/upcoming']) {
      expect(JSON.stringify(spec.paths[path]?.get?.responses)).toContain('isCancelled')
    }
  })
})
