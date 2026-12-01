import { describe, expect, it } from 'bun:test'
import { createApp } from '../app.js'
import { FAKE_API_SECRET, fakeDeps, fakeUptimeSnapshot } from '../ports/fakes.js'
import type { UptimeKumaSnapshot } from '../ports/ops.js'

// DB-free: the route reads the snapshot port; the poller that fills it is not involved.

const bearer = { Authorization: `Bearer ${FAKE_API_SECRET}` }

const snapshot: UptimeKumaSnapshot = {
  status: 'ready',
  lastUpdatedAt: '2026-12-01T10:00:00.000Z',
  staleSince: null,
  lastError: null,
  monitors: [
    {
      id: '1',
      name: 'Samba',
      type: 'group',
      url: null,
      active: true,
      status: 1,
      ping: null,
      uptime1d: 1,
      uptime30d: 0.999,
      parent: null,
      msg: null,
      lastBeatAt: null,
    },
    {
      id: '2',
      name: 'Samba - Docker',
      type: 'docker',
      url: null,
      active: true,
      status: 0,
      ping: null,
      uptime1d: 0.5,
      uptime30d: null,
      parent: '1',
      msg: 'container exited',
      lastBeatAt: '2026-12-01T10:00:00.000Z',
    },
  ],
}

const get = (snap: UptimeKumaSnapshot, headers: Record<string, string> = bearer) =>
  createApp(fakeDeps({ uptime: fakeUptimeSnapshot(snap) })).handle(
    new Request('http://localhost/uptime-kuma/monitors', { headers }),
  )

describe('GET /uptime-kuma/monitors', () => {
  it('401s without the bearer', async () => {
    expect((await get(snapshot, {})).status).toBe(401)
  })

  it('serves the snapshot as the caller parses it: status, freshness fields and the monitor list', async () => {
    const res = await get(snapshot)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(snapshot)
  })

  it.each(['warming', 'stale'] as const)('serves status %s as it is', async (status) => {
    const res = await get({ ...snapshot, status, staleSince: '2026-12-01T09:59:00.000Z' })
    expect(((await res.json()) as UptimeKumaSnapshot).status).toBe(status)
  })

  it('answers an empty monitor list while warming', async () => {
    const res = await get({
      status: 'warming',
      lastUpdatedAt: null,
      staleSince: null,
      lastError: null,
      monitors: [],
    })
    expect(await res.json()).toEqual({
      status: 'warming',
      lastUpdatedAt: null,
      staleSince: null,
      lastError: null,
      monitors: [],
    })
  })
})
