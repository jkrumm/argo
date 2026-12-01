import { beforeAll, describe, expect, it } from 'bun:test'
import { join } from 'node:path'
import { SPEC_PATH } from '../scripts/spec.js'

type Probe = {
  variables: string[]
  health: unknown
  withoutToken: number
  withToken: number
  spec: unknown
}
let probe: Probe

beforeAll(async () => {
  const proc = Bun.spawn([process.execPath, join(import.meta.dir, 'test/no-env-probe.ts')], {
    // An empty directory as cwd: bun would load a .env file from it.
    cwd: join(import.meta.dir, 'test'),
    env: { PATH: Bun.env['PATH'] ?? '' },
    stdout: 'pipe',
    stderr: 'inherit',
  })
  const out = await new Response(proc.stdout).text()
  expect(await proc.exited).toBe(0)
  const line = out.split('\n').find((l) => l.startsWith('RESULT '))
  probe = JSON.parse(line?.slice('RESULT '.length) ?? '{}') as Probe
}, 30_000)

describe('createApp on fake deps, with no environment variable set', () => {
  it('runs without the required variables', () => {
    expect(probe.variables).toEqual([])
  })

  it('answers /health with the commit of its config', () => {
    expect(probe.health).toEqual({ status: 'ok', commit: 'probe-sha' })
  })

  it('answers a domain route 401 without a token and 200 with the one of its config', () => {
    expect(probe.withoutToken).toBe(401)
    expect(probe.withToken).toBe(200)
  })

  it('serves the committed spec', async () => {
    expect(probe.spec).toEqual(await Bun.file(SPEC_PATH).json())
  })
})
