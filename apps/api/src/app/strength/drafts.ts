import { readDrafts, type WorkoutDraftMap } from '../../lib/workout-draft.js'
import type { StrengthPorts } from '../../ports/strength.js'

type Ports = Pick<StrengthPorts, 'drafts'>
export type Drafts = { drafts: WorkoutDraftMap; updated_at: string | null }

// The drafts are last-write-wins per exercise, never a merge: each PUT writes exactly one key, so two devices
// on two lifts never touch each other, and for the same lift the most recent edit is the one truth.
// See lib/workout-draft.ts for the shape and the 12-hour expiry.

export async function currentDrafts({ drafts }: Ports, now: Date): Promise<Drafts> {
  const row = await drafts.read()
  if (!row) return { drafts: {}, updated_at: null }
  return { drafts: readDrafts(row.state, now.getTime()), updated_at: row.updated_at }
}

/** Sets the draft of one exercise; `updated_at` is stamped here, never taken from the client. */
export async function saveDraft(
  { drafts }: Ports,
  exerciseId: string,
  draft: object,
  now: Date,
): Promise<Drafts> {
  const stamp = now.toISOString()
  const saved = await drafts.save(exerciseId, { ...draft, updated_at: stamp }, stamp)
  return { drafts: readDrafts(saved.state, now.getTime()), updated_at: saved.updated_at ?? stamp }
}

/** Removes the draft of one exercise. A draft that is not there is already the wanted state. */
export async function clearDraft(
  { drafts }: Ports,
  exerciseId: string,
  now: Date,
): Promise<Drafts> {
  const saved = await drafts.clear(exerciseId, now.toISOString())
  if (!saved) return { drafts: {}, updated_at: null }
  return { drafts: readDrafts(saved.state, now.getTime()), updated_at: saved.updated_at }
}
