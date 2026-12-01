import { describe, expect, it } from 'bun:test'
import { Elysia } from 'elysia'
import { createAuthGuard } from './auth-guard.js'

const SECRET = 'guard-test-secret'
const app = new Elysia().use(createAuthGuard(SECRET)).get('/guarded', () => 'ok')

const status = async (authorization?: string) => {
  const headers: Record<string, string> = authorization ? { authorization } : {}
  return (await app.handle(new Request('http://localhost/guarded', { headers }))).status
}

describe('createAuthGuard', () => {
  it('answers 200 for the right bearer', async () => {
    expect(await status(`Bearer ${SECRET}`)).toBe(200)
  })

  it('answers 401 for a wrong bearer of any length', async () => {
    for (const token of ['wrong', `${SECRET}x`, SECRET.slice(1)]) {
      expect(await status(`Bearer ${token}`)).toBe(401)
    }
    expect(await status(`Bearer ${'x'.repeat(SECRET.length)}`)).toBe(401)
  })

  it('answers 401 without a bearer', async () => {
    expect(await status()).toBe(401)
    expect(await status('Bearer ')).toBe(401)
    expect(await status(SECRET)).toBe(401)
  })
})
