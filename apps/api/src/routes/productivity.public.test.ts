import { describe, expect, it } from 'bun:test'
import { createApp } from '../app.js'
import { fakeDeps, fakeGoogleCalendar, fakeM365, fakeTickTick } from '../ports/fakes.js'

// The four paths the discovery root lists as public; the guard answers 401 for every other route.
const PUBLIC = [
  'GET /',
  'GET /health',
  'GET /oauth/google/init',
  'GET /oauth/google/callback',
] as const

describe('the public paths of the whole app', () => {
  const googleCalendar = fakeGoogleCalendar()
  const m365 = fakeM365()
  const ticktick = fakeTickTick()
  const app = createApp(fakeDeps({ googleCalendar, m365, ticktick }))
  const call = (method: string, path: string) =>
    app.handle(new Request(`http://localhost${path}`, { method }))

  it('lists exactly the four public paths in the discovery root', async () => {
    const root = (await (await call('GET', '/')).json()) as { auth: { public: string[] } }
    expect(root.auth.public).toEqual([...PUBLIC])
  })

  it('answers each public path without a token', async () => {
    for (const entry of PUBLIC) {
      const [method = 'GET', path = '/'] = entry.split(' ')
      expect((await call(method, path)).status).not.toBe(401)
    }
  })

  it('answers 401 on every spec route outside the public four, and no port is reached', async () => {
    const spec = (await (await call('GET', '/openapi/json')).json()) as {
      paths: Record<string, Record<string, unknown>>
    }
    const isPublic = new Set(PUBLIC.map((entry) => entry.replace(' ', ' ')))
    const checked: string[] = []
    for (const [path, operations] of Object.entries(spec.paths)) {
      for (const method of Object.keys(operations)) {
        const entry = `${method.toUpperCase()} ${path}`
        if (isPublic.has(entry) || path.startsWith('/openapi')) continue
        const concrete = path.replace(/\{[^}]+\}/g, 'x')
        expect({ entry, status: (await call(method.toUpperCase(), concrete)).status }).toEqual({
          entry,
          status: 401,
        })
        checked.push(entry)
      }
    }
    expect(checked).toContain('GET /calendar')
    expect(checked).toContain('POST /m365/seed')
    expect(checked).toContain('POST /ticktick/tasks')
    // The only port call is the public `init` redirect of the first tests.
    expect(googleCalendar.calls.filter(([method]) => method !== 'authUrl')).toEqual([])
    expect([...m365.calls, ...ticktick.calls]).toEqual([])
  })
})
