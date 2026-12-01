import { describe, expect, test } from 'bun:test'
import { createGarminRefresh, createSyncGuard, type GarminSyncResult } from '../cron/garmin-sync.js'
import { silent } from '../ports/fakes.js'
import { createRefreshRoute } from './daily-metrics.js'

const ok: GarminSyncResult = { errors: 0, message: 'ok', daysSynced: 1, activitiesSynced: 0 }

const idleStatus = {
  refresh_requested: false,
  in_progress: false,
  last_started_at: null,
  last_completed_at: null,
  last_status: null,
  last_message: null,
}

function setup({ enabled }: { enabled: boolean }) {
  const { promise: gate, resolve: release } = Promise.withResolvers<void>()
  const { promise: done, resolve: markDone } = Promise.withResolvers<void>()
  const guard = createSyncGuard({
    log: silent,
    begin: async () => {},
    finish: async () => markDone(),
  })
  let started = 0
  const refresh = createGarminRefresh({
    enabled,
    isRunning: guard.isRunning,
    sync: () =>
      guard(async () => {
        started += 1
        await gate
        return ok
      }),
  })
  const route = createRefreshRoute({ refresh, readStatus: async () => ({ ...idleStatus }) })
  const post = async () => {
    const res = await route.handle(new Request('http://localhost/refresh', { method: 'POST' }))
    return (await res.json()) as typeof idleStatus
  }
  return { post, release, done, guard, started: () => started }
}

describe('POST /daily-metrics/refresh', () => {
  test('starts one sync, answers while it runs, and starts no second one', async () => {
    const t = setup({ enabled: true })
    expect(await t.post()).toEqual({ ...idleStatus, in_progress: true })
    expect(await t.post()).toEqual({ ...idleStatus, in_progress: true })
    expect(t.started()).toBe(1)
    t.release()
    await t.done
  })

  test('syncs nothing when syncing is switched off', async () => {
    const t = setup({ enabled: false })
    expect(await t.post()).toEqual(idleStatus)
    expect(t.started()).toBe(0)
    expect(t.guard.isRunning()).toBe(false)
  })
})
