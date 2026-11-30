import { afterAll, beforeEach, describe, expect, it } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCodeExchange } from '../clients/google.js'
import { createTokenStore } from '../clients/oauth-token-store.js'
import type { tracedFetch } from '../lib/traced-fetch.js'
import { createOauthRoutes } from './oauth.js'

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

// Google's two endpoints: the token exchange succeeds, so only the guards stand between a callback and the store.
const google = (async (input) => {
  if (String(input).includes('userinfo')) return Response.json({ email: 'Owner@example.com' })
  return Response.json({ access_token: 'access', refresh_token: 'refresh', expires_in: 3600 })
}) satisfies typeof tracedFetch

let dir: string
let routes: ReturnType<typeof createOauthRoutes>

function build(allowedEmails: string[]) {
  const store = createTokenStore(dir)
  routes = createOauthRoutes({
    exchangeCode: createCodeExchange({ store, allowedEmails, fetchFn: google }),
  })
}

const saved = () => {
  const path = join(dir, 'oauth-tokens.json')
  return existsSync(path) ? readFileSync(path, 'utf-8') : null
}

const get = (path: string) => routes.handle(new Request(`http://localhost${path}`))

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

describe('GET /oauth/google/callback', () => {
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
