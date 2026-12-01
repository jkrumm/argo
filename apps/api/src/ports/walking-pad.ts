import type { DetectedAchievement, WalkingPadSessionRow } from '../lib/walking-pad-formulas.js'

/** A closed session as the daemon posts it. */
export type WalkingPadSessionInput = WalkingPadSessionRow

/** A stored session: the posted columns plus the server-side insert time. */
export type WalkingPadSessionRecord = WalkingPadSessionRow & { created_at: string | null }

/** A stored achievement; `confetti` is the table's 0/1 flag. */
export type WalkingPadAchievementRecord = {
  id: number
  type: string
  session_uuid: string | null
  value: number | null
  title: string
  description: string
  confetti: number
  unlocked_at: string
}

export type PriorAchievementRow = { type: string; value: number | null; unlocked_at: string }

/** The closed-session tables. SQL only: its test runs on a real Postgres (`walking-pad.server.test.ts`). */
export type WalkingPadStore = {
  /** Insert, or overwrite the row of the same `uuid`; `created` is false for an overwrite. */
  upsertSession(input: WalkingPadSessionInput): Promise<{ created: boolean }>
  /** True when a row was removed. */
  deleteSession(uuid: string): Promise<boolean>
  listSessions(page: {
    page: number
    limit: number
    order: 'asc' | 'desc'
  }): Promise<{ rows: WalkingPadSessionRecord[]; total: number }>
  /** The four columns the totals add up, of the sessions whose `started_at` is inside the window (both ends in). */
  totalsRows(
    from: Date,
    to: Date,
  ): Promise<Pick<WalkingPadSessionRow, 'duration_s' | 'distance_m' | 'steps' | 'kcal'>[]>
  /** The sessions whose `started_at` is inside the window (both ends in). */
  sessionsBetween(from: Date, to: Date): Promise<WalkingPadSessionRecord[]>
  allSessions(): Promise<WalkingPadSessionRecord[]>
  priorAchievements(): Promise<PriorAchievementRow[]>
  insertAchievements(detected: ReadonlyArray<DetectedAchievement>): Promise<void>
  /** Newest unlock first; `since` keeps the unlocks at or after it. */
  listAchievements(filter: {
    since: string | undefined
    limit: number
  }): Promise<WalkingPadAchievementRecord[]>
}

/** What the daemon posts to `POST /walking-pad/live` about the running session. */
export type LiveSnapshotInput = {
  uuid: string
  started_at: string
  state: 'active' | 'paused' | 'ended'
  duration_s: number
  distance_m: number
  steps: number
  current_speed_kmh: number
  avg_speed_kmh: number
  max_speed_kmh: number
  kcal: number
  pause_count: number
  sample_at: string
}

export type LiveSnapshot = LiveSnapshotInput & { received_at: string }

/** The one live snapshot (single daemon, single Mac), kept in memory: a restart forgets it, the next tick restores it. */
export type LiveSnapshotStore = {
  get(): LiveSnapshot | null
  set(snapshot: LiveSnapshot): void
  clear(): void
}

export type WalkingPadPorts = {
  walkingPad: WalkingPadStore
  walkingPadLive: LiveSnapshotStore
}
