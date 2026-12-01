import { afterAll, beforeEach, describe, expect, it } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../app.js'
import { createGoogleCalendar } from '../clients/google.js'
import { createTokenStore } from '../clients/oauth-token-store.js'
import type { tracedFetch } from '../lib/traced-fetch.js'
import { fakeConfig, fakeDeps } from '../ports/fakes.js'

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

// Google's two endpoints: the token exchange succeeds, so only the guards stand between a callback and the store.
const google = (async (input) => {
  if (String(input as unknown).includes('userinfo'))
    return Response.json({ email: 'Owner@example.com' })
  return Response.json({ access_token: 'access', refresh_token: 'refresh', expires_in: 3600 })
}) satisfies typeof tracedFetch

let dir: string
let app: ReturnType<typeof createApp>

function build(allowedEmails: string[]) {
  // The real Google adapter on a temp token file, with Google's two endpoints faked.
  const config = { ...fakeConfig(), GOOGLE_ALLOWED_EMAIL: allowedEmails.join(',') }
  const googleCalendar = createGoogleCalendar({
    config,
    tokenStore: createTokenStore(dir),
    fetchFn: google,
  })
  app = createApp(fakeDeps({ googleCalendar }))
}

const saved = () => {
  const path = join(dir, 'oauth-tokens.json')
  return existsSync(path) ? readFileSync(path, 'utf-8') : null
}

const get = (path: string) => app.handle(new Request(`http://localhost${path}`))

async function issueState(): Promise<string> {
  const res = await get('/oauth/google/init')
  expect(res.status).toBe(302)
  const state = new URL(res.headers.get('location') ?? '').searchParams.get('state')
  if (!state) throw new Error('no state in Location')
  return state
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'argo-oauth-'))
  dirs.push(dir)
  build(['owner@example.com'])
})

describe('GET /oauth/google/init', () => {
  it('redirects to the consent URL with a fresh state each time', async () => {
    const first = await issueState()
    expect(await issueState()).not.toBe(first)
  })
})

describe('GET /oauth/google/callback', () => {
  it('answers 400 on a provider error and 400 when the code is missing, each after spending the state', async () => {
    const denied = await get(
      `/oauth/google/callback?error=access_denied&state=${await issueState()}`,
    )
    expect(denied.status).toBe(400)
    expect(await denied.text()).toBe('OAuth error: access_denied')
    const state = await issueState()
    const bare = await get(`/oauth/google/callback?state=${state}`)
    expect(bare.status).toBe(400)
    expect(await bare.text()).toBe('Missing code parameter')
    expect((await get(`/oauth/google/callback?code=x&state=${state}`)).status).toBe(400)
    expect(saved()).toBeNull()
  })

  it('saves tokens for an issued state and an allowed account', async () => {
    const res = await get(`/oauth/google/callback?code=x&state=${await issueState()}`)
    expect(res.status).toBe(200)
    expect(saved()).toContain('refresh')
  })

  it('answers 400 without state and leaves the store unchanged', async () => {
    await issueState()
    const res = await get('/oauth/google/callback?code=x')
    expect(res.status).toBe(400)
    expect(saved()).toBeNull()
  })

  it('answers 400 on an unknown state and leaves the store unchanged', async () => {
    await issueState()
    const res = await get('/oauth/google/callback?code=x&state=forged')
    expect(res.status).toBe(400)
    expect(saved()).toBeNull()
  })

  it('answers 400 on a reused state and keeps the first save', async () => {
    const state = await issueState()
    expect((await get(`/oauth/google/callback?code=x&state=${state}`)).status).toBe(200)
    const first = saved()
    const res = await get(`/oauth/google/callback?code=y&state=${state}`)
    expect(res.status).toBe(400)
    expect(saved()).toBe(first)
  })

  it('refuses every account when the allowlist is empty', async () => {
    build([])
    const res = await get(`/oauth/google/callback?code=x&state=${await issueState()}`)
    expect(res.status).toBe(500)
    expect(await res.text()).toContain('GOOGLE_ALLOWED_EMAIL is empty')
    expect(saved()).toBeNull()
  })

  it('refuses an account that is not on the list', async () => {
    build(['someone@example.com'])
    const res = await get(`/oauth/google/callback?code=x&state=${await issueState()}`)
    expect(res.status).toBe(500)
    expect(saved()).toBeNull()
  })
})
