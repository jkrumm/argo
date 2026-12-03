import { describe, expect, it } from 'bun:test'
import { createHealth } from 'basalt-server/lifecycle'
import { createApp } from '../app.js'
import { fakeDeps } from '../ports/fakes.js'

const get = (health: ReturnType<typeof createHealth>) =>
  createApp(fakeDeps({ health })).handle(new Request('http://localhost/health'))

describe('GET /health', () => {
  it('answers 200 with the lifecycle report', async () => {
    const response = await get(createHealth('abc1234'))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ status: 'ok', version: 'abc1234', reasons: [] })
  })

  it('answers 200 degraded with the fixed reason codes', async () => {
    const health = createHealth('abc1234')
    health.setReason('mail-core', 'unreachable')
    const response = await get(health)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      status: 'degraded',
      version: 'abc1234',
      reasons: ['unreachable'],
    })
  })

  it('answers 503 draining once the process was told to stop', async () => {
    const health = createHealth('abc1234')
    health.drain()
    const response = await get(health)
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ status: 'draining', version: 'abc1234', reasons: [] })
  })
})
