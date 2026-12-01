import {
  ACHIEVEMENT_TYPES,
  detectWalkingPadAchievements,
  type DetectedAchievement,
} from './walking-pad-formulas.js'
import type {
  LiveSnapshotInput,
  LiveSnapshotStore,
  WalkingPadSessionInput,
  WalkingPadStore,
} from '../ports/walking-pad.js'

type SessionPorts = { walkingPad: WalkingPadStore; walkingPadLive: LiveSnapshotStore }

/** A snapshot older than this (by its own `sample_at`) is treated as absent: a crashed daemon is not "live" forever. */
export const LIVE_TTL_MS = 15_000

/**
 * Stores a closed session (overwriting the row of the same uuid), drops the live snapshot of that session and
 * unlocks what it earned. `created` is false when the uuid was already stored.
 */
export async function recordSession(
  { walkingPad, walkingPadLive }: SessionPorts,
  input: WalkingPadSessionInput,
  now: Date,
): Promise<{ created: boolean; achievements: ReadonlyArray<DetectedAchievement> }> {
  const { created } = await walkingPad.upsertSession(input)
  // The dashboard would otherwise keep polling stale "live" data until the TTL.
  if (walkingPadLive.get()?.uuid === input.uuid) walkingPadLive.clear()
  return { created, achievements: await unlockAchievements(walkingPad, input.uuid, now) }
}

/** Deletes a session and the live snapshot that referenced it. True when a row was removed. */
export async function removeSession(
  { walkingPad, walkingPadLive }: SessionPorts,
  uuid: string,
): Promise<boolean> {
  const deleted = await walkingPad.deleteSession(uuid)
  if (walkingPadLive.get()?.uuid === uuid) walkingPadLive.clear()
  return deleted
}

async function unlockAchievements(
  store: WalkingPadStore,
  sessionUuid: string,
  now: Date,
): Promise<ReadonlyArray<DetectedAchievement>> {
  const [sessions, prior] = await Promise.all([store.allSessions(), store.priorAchievements()])

  const known = prior
    .filter((p) => ACHIEVEMENT_TYPES.includes(p.type as (typeof ACHIEVEMENT_TYPES)[number]))
    .map((p) => ({
      type: p.type as (typeof ACHIEVEMENT_TYPES)[number],
      value: p.value,
      unlocked_at: p.unlocked_at,
    }))

  const detected = detectWalkingPadAchievements(sessionUuid, sessions, known, now)
  if (detected.length === 0) return []
  await store.insertAchievements(detected)
  return detected
}

export type SessionTotals = {
  sessions: number
  duration_s: number
  distance_m: number
  steps: number
  kcal: number
  avg_session_min: number | null
}

export function sessionTotals(
  rows: ReadonlyArray<{ duration_s: number; distance_m: number; steps: number; kcal: number }>,
): SessionTotals {
  const sessions = rows.length
  const duration_s = rows.reduce((acc, r) => acc + r.duration_s, 0)
  const distance_m = rows.reduce((acc, r) => acc + r.distance_m, 0)
  const steps = rows.reduce((acc, r) => acc + r.steps, 0)
  const kcal = rows.reduce((acc, r) => acc + r.kcal, 0)
  return {
    sessions,
    duration_s,
    distance_m: Math.round(distance_m),
    steps,
    kcal: Math.round(kcal * 10) / 10,
    avg_session_min: sessions === 0 ? null : Math.round((duration_s / sessions / 60) * 10) / 10,
  }
}

/** The daemon posts every ~1 s while a session runs and `state: ended` once at its close, which clears the slot. */
export function pushLive(
  live: LiveSnapshotStore,
  snapshot: LiveSnapshotInput,
  now: Date,
): { cleared: boolean } {
  if (snapshot.state === 'ended') {
    live.clear()
    return { cleared: true }
  }
  live.set({ ...snapshot, received_at: now.toISOString() })
  return { cleared: false }
}

export function readLive(live: LiveSnapshotStore, now: Date) {
  const snapshot = live.get()
  if (snapshot === null) return { snapshot: null }
  const ageMs = now.getTime() - new Date(snapshot.sample_at).getTime()
  if (ageMs > LIVE_TTL_MS) {
    live.clear()
    return { snapshot: null }
  }
  return { snapshot: { ...snapshot, age_s: Math.round(ageMs / 1000) } }
}
