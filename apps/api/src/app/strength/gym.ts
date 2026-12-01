import { z } from 'zod'
import type { StrengthPorts } from '../../ports/strength.js'

// The gym equipment config the strength tracker loads weights against. Its shape is owned by the dashboard
// (`apps/dashboard/src/lib/gym-profile.ts`); these schemas are the wire contract that keeps the stored blob
// honest. The column is jsonb, so validation here is the only thing standing between a typo and a gym
// profile that no longer parses on the client.
const BarSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  weight_kg: z.number().positive(),
})

const PlateSchema = z.object({
  weight_kg: z.number().positive(),
  // Total plates owned, NOT per side.
  count: z.number().int().nonnegative(),
})

const ExerciseLoadingSchema = z.object({
  mode: z.enum(['barbell', 'single', 'free']),
  barId: z.string().optional(),
})

const GymProfileSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  bars: z.array(BarSchema),
  plates: z.array(PlateSchema),
  defaultBarId: z.string(),
  exercises: z.record(z.string(), ExerciseLoadingSchema),
})

export const GymStateSchema = z.object({
  activeId: z.string(),
  profiles: z.array(GymProfileSchema),
})

export type GymState = z.infer<typeof GymStateSchema>
export type GymConfig = { state: GymState | null; updated_at: string | null }

/**
 * `state: null` is the un-seeded case, not an error: the first client to load writes its own profile up. The
 * seed lives in exactly one place (the dashboard), so nothing here fills in a default.
 */
export async function readGym({ gym }: Pick<StrengthPorts, 'gym'>): Promise<GymConfig> {
  const row = await gym.read()
  if (!row) return { state: null, updated_at: null }
  return { state: GymStateSchema.parse(row.state), updated_at: row.updated_at }
}

/** Replaces the whole state. `state` is already validated and is exactly what was written, so it is echoed. */
export async function replaceGym(
  { gym }: Pick<StrengthPorts, 'gym'>,
  state: GymState,
  now: Date,
): Promise<GymConfig> {
  const stamp = now.toISOString()
  const updated = await gym.replace(state, stamp)
  return { state, updated_at: updated ?? stamp }
}
