import { Elysia } from 'elysia'
import { z } from 'zod'
import { clearDraft, currentDrafts, saveDraft } from '../app/strength/drafts.js'
import { DraftMapSchema, DraftSchema } from '../lib/workout-draft.js'
import type { AppDeps } from '../ports/deps.js'

// The in-progress workout — what is on screen between opening the form and
// pressing Save. Shape is owned by the dashboard
// (`apps/dashboard/src/lib/queries/workout-draft.ts`); `../lib/workout-draft` is
// the wire contract that keeps the stored blob honest, since the column is jsonb.
//
// ── Conflict policy: last-write-wins per exercise, never a merge ─────────────
//
// The stored value is a map keyed by `exercise_id`, and each entry is replaced
// whole. Two reasons not to merge:
//
//  1. Per-exercise keys already remove the collision that actually happens.
//     A session driven from two devices is normally two different lifts — the
//     laptop on bench while the phone is on squat. Those never touch the same
//     key, and each PUT writes exactly one key (`jsonb_set` on one path), so
//     neither device can clobber the other's draft.
//  2. For the residual case — both devices on the SAME exercise — a set list is
//     a small ordered structure whose entries are positional. A field-level
//     merge of two set arrays produces sets that nobody entered (device A's
//     weight against device B's reps). One session being driven from two places
//     has exactly one truth: the most recent edit. So the whole draft is
//     replaced, and the loser's edit is dropped rather than blended.
//
// The client is what keeps last-write-wins from meaning "the poll overwrites me
// mid-keystroke": it only adopts a remote draft while its own copy is settled
// (nothing focused, nothing pending). See the client module for that half.
const ResponseSchema = z.object({
  drafts: DraftMapSchema,
  updated_at: z.string().nullable(),
})

export function createWorkoutDraftRoutes(deps: Pick<AppDeps, 'drafts' | 'clock'>) {
  return new Elysia({ prefix: '/workout-draft' })
    .get('', () => currentDrafts(deps, deps.clock()), {
      response: ResponseSchema,
      detail: {
        tags: ['Strength'],
        summary: 'Get in-progress workout drafts',
        description:
          'Returns the workout currently being entered on any device, as a map keyed by exercise_id — each entry holding the session date, its set list (weight/reps/type) and how many sets have been checked off. This is unsaved scratch state that lets a session started on one device be picked up on another; it is NOT training history. Entries older than 12 hours are treated as abandoned and are not returned. For logged sessions use GET /workouts. Write with PUT /workout-draft/{exerciseId} and clear with DELETE /workout-draft/{exerciseId}.',
        security: [{ BearerAuth: [] }],
      },
    })
    .put(
      '/:exerciseId',
      ({ params, body }) => saveDraft(deps, params.exerciseId, body, deps.clock()),
      {
        params: z.object({ exerciseId: z.string().min(1) }),
        body: DraftSchema.omit({ updated_at: true }),
        response: ResponseSchema,
        detail: {
          tags: ['Strength'],
          summary: 'Save the in-progress draft for one exercise',
          description:
            "Upserts the draft for a single exercise_id — send the whole draft ({ date, sets, completedCount }), not a patch. updated_at is stamped server-side, so callers must not send it. Only this exercise's key is written, so concurrent drafts for other exercises are never disturbed; the same exercise is last-write-wins with no merge. Returns the full draft map after the write. This does NOT log a workout — use POST /workouts for that, then DELETE /workout-draft/{exerciseId} to clear the scratch state.",
          security: [{ BearerAuth: [] }],
        },
      },
    )
    .delete('/:exerciseId', ({ params }) => clearDraft(deps, params.exerciseId, deps.clock()), {
      params: z.object({ exerciseId: z.string().min(1) }),
      response: ResponseSchema,
      detail: {
        tags: ['Strength'],
        summary: 'Clear the in-progress draft for one exercise',
        description:
          'Removes one exercise_id from the draft map — what the dashboard calls after POST /workouts succeeds, so the session that was just logged stops being offered as unsaved work on the other device. Idempotent: deleting a draft that is not there is a no-op. Returns the remaining draft map.',
        security: [{ BearerAuth: [] }],
      },
    })
}
