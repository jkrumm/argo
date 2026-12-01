import { Elysia } from 'elysia'
import { z } from 'zod'
import type { AppDeps } from '../ports/deps.js'

const ExerciseRowSchema = z.object({
  id: z.string(),
  name: z.string(),
  category: z.string(),
  muscle_group: z.string(),
  is_bodyweight: z.number().nullable(),
  display_order: z.number().nullable(),
})

export function createExerciseRoutes({ exercises }: Pick<AppDeps, 'exercises'>) {
  return new Elysia({ prefix: '/exercises' }).get(
    '',
    async ({ query }) => {
      const { rows, total } = await exercises.page({
        page: query.page ?? 1,
        limit: query.limit ?? 50,
        sort: query.sort ?? 'display_order',
        order: query.order ?? 'asc',
      })
      return { data: rows, total }
    },
    {
      query: z.object({
        page: z.coerce.number().int().min(1).default(1).optional(),
        limit: z.coerce.number().int().min(1).max(200).default(50).optional(),
        sort: z.enum(['display_order', 'name', 'category']).optional(),
        order: z.enum(['asc', 'desc']).default('asc').optional(),
      }),
      response: z.object({
        data: z.array(ExerciseRowSchema),
        total: z.number().int(),
      }),
      detail: {
        tags: ['Strength'],
        summary: 'List the exercise catalog',
        description:
          'Returns paginated reference catalog of strength exercises (id, name, category, muscle_group, is_bodyweight flag). `page` is 1-indexed, `limit` ≤ 200. Sort: display_order (default, the curated UI order), name (alphabetical), category. The exercise.id values returned here are the same strings accepted by `?exercise=` on /workouts and `{exerciseId}` on /workouts/summary/composite/{exerciseId}.',
        security: [{ BearerAuth: [] }],
      },
    },
  )
}
