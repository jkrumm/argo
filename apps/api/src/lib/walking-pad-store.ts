import { and, asc, count, desc, eq, gte, lte, sql } from 'drizzle-orm'
import type { Db } from '../db/index.js'
import { walkingPadAchievements, walkingPadSessions } from '../db/schema.js'
import type { WalkingPadStore } from '../ports/walking-pad.js'

const startedBetween = (from: Date, to: Date) =>
  and(
    gte(walkingPadSessions.started_at, from.toISOString()),
    lte(walkingPadSessions.started_at, to.toISOString()),
  )

/** The production `WalkingPadStore`: Drizzle over Postgres. */
export function createWalkingPadStore(db: Db): WalkingPadStore {
  return {
    async upsertSession(input) {
      // The daemon retries on transient failures and may re-emit totals after a crash mid-flush: a second
      // POST of the same uuid overwrites the row.
      const existing = await db
        .select({ uuid: walkingPadSessions.uuid })
        .from(walkingPadSessions)
        .where(sql`${walkingPadSessions.uuid} = ${input.uuid}`)
        .limit(1)

      await db
        .insert(walkingPadSessions)
        .values(input)
        .onConflictDoUpdate({
          target: walkingPadSessions.uuid,
          set: {
            started_at: input.started_at,
            ended_at: input.ended_at,
            duration_s: input.duration_s,
            distance_m: input.distance_m,
            steps: input.steps,
            avg_speed_kmh: input.avg_speed_kmh,
            max_speed_kmh: input.max_speed_kmh,
            kcal: input.kcal,
            pause_count: input.pause_count,
          },
        })
      return { created: existing.length === 0 }
    },

    async deleteSession(uuid) {
      const removed = await db
        .delete(walkingPadSessions)
        .where(eq(walkingPadSessions.uuid, uuid))
        .returning({ uuid: walkingPadSessions.uuid })
      return removed.length > 0
    },

    async listSessions({ page, limit, order }) {
      const [rows, countResult] = await Promise.all([
        db
          .select()
          .from(walkingPadSessions)
          .orderBy(
            order === 'asc'
              ? asc(walkingPadSessions.started_at)
              : desc(walkingPadSessions.started_at),
          )
          .limit(limit)
          .offset((page - 1) * limit),
        db.select({ count: count() }).from(walkingPadSessions),
      ])
      return { rows, total: Number(countResult[0]?.count ?? 0) }
    },

    totalsRows(from, to) {
      return db
        .select({
          duration_s: walkingPadSessions.duration_s,
          distance_m: walkingPadSessions.distance_m,
          steps: walkingPadSessions.steps,
          kcal: walkingPadSessions.kcal,
        })
        .from(walkingPadSessions)
        .where(startedBetween(from, to))
    },

    sessionsBetween(from, to) {
      return db.select().from(walkingPadSessions).where(startedBetween(from, to))
    },

    // Streak and momentum need the full history; the table is small (one row per closed session).
    allSessions() {
      return db.select().from(walkingPadSessions)
    },

    priorAchievements() {
      return db
        .select({
          type: walkingPadAchievements.type,
          value: walkingPadAchievements.value,
          unlocked_at: walkingPadAchievements.unlocked_at,
        })
        .from(walkingPadAchievements)
    },

    async insertAchievements(detected) {
      await db.insert(walkingPadAchievements).values(
        detected.map((d) => ({
          type: d.type,
          session_uuid: d.session_uuid,
          value: d.value,
          title: d.title,
          description: d.description,
          confetti: d.confetti ? 1 : 0,
        })),
      )
    },

    listAchievements({ since, limit }) {
      return db
        .select()
        .from(walkingPadAchievements)
        .where(since !== undefined ? gte(walkingPadAchievements.unlocked_at, since) : undefined)
        .orderBy(desc(walkingPadAchievements.unlocked_at))
        .limit(limit)
    },
  }
}
