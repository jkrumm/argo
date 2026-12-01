import { describe, expect, it } from 'bun:test'
import { join } from 'node:path'
import { buildSpec, schemaGaps, SPEC_PATH, specDifference, type Spec } from '../scripts/spec.js'
import { createApp } from './app.js'
import { fakeDeps } from './ports/fakes.js'

const committed = () => Bun.file(SPEC_PATH).text()

describe('committed openapi.json', () => {
  it('equals the spec the app builds, byte for byte (fix: make spec)', async () => {
    expect(specDifference(await committed(), await buildSpec())).toBeNull()
  })

  it('is built to the same bytes twice in one process and in another process', async () => {
    const first = await buildSpec()
    expect(specDifference(first, await buildSpec())).toBeNull()

    const child = Bun.spawn(
      [process.execPath, join(import.meta.dir, '../scripts/spec.ts'), '--print'],
      { stdout: 'pipe', stderr: 'inherit' },
    )
    const printed = await new Response(child.stdout).text()
    expect(await child.exited).toBe(0)
    expect(specDifference(first, printed)).toBeNull()
  })

  it('names the first line that differs', async () => {
    const spec = await committed()
    const edited = spec.replace('"Argo API"', '"Argo APi"')
    expect(specDifference(spec, edited)).toContain('make spec')
    expect(specDifference(spec, edited)).toContain('Argo APi')
  })
})

describe('response schemas', () => {
  it('covers every JSON route for every status the spec lists', async () => {
    const app = createApp(fakeDeps())
    const spec = JSON.parse(await buildSpec()) as Spec
    expect(schemaGaps(app.routes, spec)).toEqual([])
  })

  it('names a route without a schema, one outside the spec and a stale exemption', () => {
    const spec: Spec = {
      paths: {
        '/bare': { get: {} },
        '/opaque': {
          get: { responses: { '200': { content: { 'application/json': { schema: {} } } } } },
        },
        '/half/{id}': {
          get: {
            responses: {
              '200': { content: { 'application/json': { schema: { type: 'object' } } } },
              '304': {},
              '404': {},
            },
          },
        },
      },
    }
    const routes = ['/bare', '/opaque', '/half/:id', '/hidden'].map((path) => ({
      method: 'GET',
      path,
    }))
    expect(schemaGaps(routes, spec, { 'GET /nothing': 'stale' })).toEqual([
      'GET /bare: no success response',
      'GET /opaque: 200 has no schema',
      'GET /half/:id: 404 has no schema',
      'GET /hidden: not in the spec',
      'GET /nothing: exempt, but no route answers it',
    ])
  })
})
