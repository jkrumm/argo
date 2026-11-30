import { describe, expect, it } from 'bun:test'
import { Elysia } from 'elysia'
import { env } from '../env.js'
import { authGuard } from './auth-guard.js'

const app = new Elysia().use(authGuard).get('/guarded', () => 'ok')

const status = async (authorization?: string) => {
  const headers: Record<string, string> = authorization ? { authorization } : {}
  return (await app.handle(new Request('http://localhost/guarded', { headers }))).status
}

describe('authGuard', () => {
  it('answers 200 for the right bearer', async () => {
    expect(await status(`Bearer ${env.API_SECRET}`)).toBe(200)
  })

  it('answers 401 for a wrong bearer of any length', async () => {
    for (const token of ['wrong', `${env.API_SECRET}x`, env.API_SECRET.slice(1)]) {
      expect(await status(`Bearer ${token}`)).toBe(401)
    }
    expect(await status(`Bearer ${'x'.repeat(env.API_SECRET.length)}`)).toBe(401)
  })

  it('answers 401 without a bearer', async () => {
    expect(await status()).toBe(401)
    expect(await status('Bearer ')).toBe(401)
    expect(await status(env.API_SECRET)).toBe(401)
  })
})
