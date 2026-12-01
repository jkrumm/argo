import { describe, it, expect } from 'bun:test'
import type { Socket } from 'socket.io-client'
import { UptimeKumaClient, type UptimeKumaConfig, type UptimeKumaRuntime } from './uptime-kuma.js'

const config: UptimeKumaConfig = { url: 'http://kuma.invalid', username: 'u', password: 'p' }

// ── Fake socket: records handlers so a test can fire Kuma events ─────────

type Handler = (...args: unknown[]) => void

function connectedClient() {
  const handlers = new Map<string, Handler>()
  const socket = {
    on: (event: string, fn: Handler) => handlers.set(event, fn),
    io: { on: () => undefined },
    emit: () => undefined,
  }
  const client = new UptimeKumaClient(config)
  // bindListeners is private; the fake socket stands in for the socket.io connection.
  client['bindListeners'](socket as never)
  return { client, fire: (event: string, ...args: unknown[]) => handlers.get(event)?.(...args) }
}

const group = { id: 1, name: 'Samba', type: 'group', active: true, parent: null }
const child = {
  id: 2,
  name: 'Samba - Docker',
  type: 'docker',
  active: true,
  parent: 1,
}

function monitor(client: UptimeKumaClient, id: string) {
  return client.getSnapshot().monitors.find((m) => m.id === id)
}

describe('uptime-kuma client: parent', () => {
  it('maps parent from monitorList as a string, null for top-level', () => {
    const { client, fire } = connectedClient()
    fire('monitorList', { '1': group, '2': child })
    expect(monitor(client, '1')?.parent).toBeNull()
    expect(monitor(client, '2')?.parent).toBe('1')
  })

  it('takes parent from updateMonitorIntoList, including a move out of a group', () => {
    const { client, fire } = connectedClient()
    fire('monitorList', { '1': group, '2': child })
    fire('updateMonitorIntoList', { '2': { ...child, parent: null } })
    expect(monitor(client, '2')?.parent).toBeNull()
    fire('updateMonitorIntoList', { '2': { ...child, parent: 1 } })
    expect(monitor(client, '2')?.parent).toBe('1')
  })

  it('treats a missing parent as null', () => {
    const { client, fire } = connectedClient()
    const { parent: _parent, ...noParent } = group
    fire('monitorList', { '1': noParent })
    expect(monitor(client, '1')?.parent).toBeNull()
  })
})

describe('uptime-kuma client: msg and lastBeatAt', () => {
  it('is null before any heartbeat', () => {
    const { client, fire } = connectedClient()
    fire('monitorList', { '2': child })
    expect(monitor(client, '2')).toMatchObject({ msg: null, lastBeatAt: null })
  })

  it('takes the newest beat of heartbeatList; Kuma time is UTC', () => {
    const { client, fire } = connectedClient()
    fire('monitorList', { '2': child })
    fire('heartbeatList', 2, [
      { status: 1, ping: null, time: '2026-10-31 10:00:00.000', msg: 'old' },
      { status: 0, ping: null, time: '2026-10-31 10:05:30.250', msg: 'container exited' },
    ])
    expect(monitor(client, '2')).toMatchObject({
      status: 0,
      msg: 'container exited',
      lastBeatAt: '2026-10-31T10:05:30.250Z',
    })
  })

  it('a live heartbeat replaces msg and lastBeatAt; an empty msg becomes null', () => {
    const { client, fire } = connectedClient()
    fire('monitorList', { '2': child })
    fire('heartbeatList', 2, [{ status: 0, ping: null, time: '2026-10-31 10:05:30', msg: 'down' }])
    fire('heartbeat', { monitorID: 2, status: 1, ping: 12, time: '2026-10-31 10:06:00', msg: '' })
    expect(monitor(client, '2')).toMatchObject({
      status: 1,
      ping: 12,
      msg: null,
      lastBeatAt: '2026-10-31T10:06:00.000Z',
    })
  })

  it('a heartbeat without msg or with an unparseable time yields nulls', () => {
    const { client, fire } = connectedClient()
    fire('monitorList', { '2': child })
    fire('heartbeat', { monitorID: 2, status: 1, ping: 5, time: 'garbage' })
    expect(monitor(client, '2')).toMatchObject({ msg: null, lastBeatAt: null })
  })
})

// ── The poller's lifecycle: an injected socket, clock and timer ─────────────

function started() {
  const handlers = new Map<string, Handler>()
  const emitted: string[] = []
  let connected: { url: string } | null = null
  let connects = 0
  let disconnected = false
  const socket = {
    on: (event: string, fn: Handler) => handlers.set(event, fn),
    io: { on: () => undefined },
    emit: (event: string) => emitted.push(event),
    removeAllListeners: () => handlers.clear(),
    disconnect: () => {
      disconnected = true
    },
  }
  let nowMs = Date.parse('2026-12-01T10:00:00.000Z')
  const timers = new Map<number, () => void>()
  let nextTimer = 1
  const runtime: UptimeKumaRuntime = {
    connect: (url) => {
      connected = { url }
      connects += 1
      return socket as unknown as Socket
    },
    now: () => nowMs,
    setInterval: (fn) => {
      timers.set(nextTimer, fn)
      return nextTimer++ as unknown as NodeJS.Timeout
    },
    clearInterval: (timer) => void timers.delete(timer as unknown as number),
  }
  const client = new UptimeKumaClient(config, runtime)
  return {
    client,
    emitted,
    timers,
    fire: (event: string, ...args: unknown[]) => handlers.get(event)?.(...args),
    advance: (ms: number) => {
      nowMs += ms
      for (const tick of timers.values()) tick()
    },
    connected: () => connected,
    connects: () => connects,
    disconnected: () => disconnected,
  }
}

describe('uptime-kuma client: start and stop', () => {
  it('does not connect at construction and connects to the configured URL on start', () => {
    const run = started()
    expect(run.connected()).toBeNull()
    run.client.start()
    expect(run.connected()).toEqual({ url: config.url })
    expect(run.client.getSnapshot().status).toBe('warming')
  })

  it('stays idle without a URL', () => {
    const calls: string[] = []
    const client = new UptimeKumaClient(
      { ...config, url: '' },
      // oxlint-disable-next-line typescript/no-unsafe-class-instance-assignment -- a stub socket: only the connect call is observed
      { connect: () => (calls.push('connect'), {} as Socket) },
    )
    client.start()
    expect(calls).toEqual([])
  })

  it('is ready after the monitor list and turns stale when the timer finds no event for over 60 s', () => {
    const run = started()
    run.client.start()
    run.fire('connect')
    run.fire('monitorList', { '2': child })
    expect(run.client.getSnapshot()).toMatchObject({ status: 'ready', staleSince: null })

    run.advance(30_000)
    expect(run.client.getSnapshot().status).toBe('ready')
    run.advance(31_000)
    const stale = run.client.getSnapshot()
    expect(stale.status).toBe('stale')
    expect(stale.staleSince).toBe(stale.lastUpdatedAt)

    run.fire('heartbeat', { monitorID: 2, status: 1, ping: 5, time: '2026-12-01 10:02:00' })
    expect(run.client.getSnapshot()).toMatchObject({ status: 'ready', staleSince: null })
  })

  it('a disconnect marks the snapshot stale with the reason', () => {
    const run = started()
    run.client.start()
    run.fire('monitorList', { '2': child })
    run.fire('disconnect', 'transport close')
    expect(run.client.getSnapshot()).toMatchObject({
      status: 'stale',
      lastError: 'disconnected: transport close',
    })
  })

  it('stop clears the timer, drops the socket and a second start reconnects', async () => {
    const run = started()
    run.client.start()
    expect(run.timers.size).toBe(1)
    await run.client.stop()
    expect(run.timers.size).toBe(0)
    expect(run.disconnected()).toBe(true)
    run.client.start()
    expect(run.connects()).toBe(2)
    expect(run.timers.size).toBe(1)
  })
})
