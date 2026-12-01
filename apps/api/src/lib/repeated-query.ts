import { Elysia } from 'elysia'

/**
 * Elysia 2 reads array query keys only from TypeBox schemas: on a Zod query a repeated key keeps its
 * last value. Put every repeated key back as an array, as 1.4 did. (Comma splitting is not restored.)
 */
export const repeatedQueryArrays = new Elysia({ name: 'repeated-query-arrays' }).onTransform(
  'global',
  ({ request, query }) => {
    const params = new URL(request.url).searchParams
    for (const key of new Set(params.keys())) {
      const values = params.getAll(key)
      if (values.length > 1) (query as Record<string, unknown>)[key] = values
    }
  },
)
