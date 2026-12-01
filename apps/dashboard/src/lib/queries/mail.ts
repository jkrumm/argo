import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query'
import { unwrap } from 'basalt-ui'
import { api } from '../eden'

/** One page of topics; also the most the needs-you count can count before it says "100+". */
const PAGE = 50
const NEEDS_ME_MAX = 100

export const mailQueries = {
  all: () => ['mail'] as const,
  /** Open topics as the gateway ranks them; `showAll` adds the low-importance ones. */
  topics: (showAll: boolean) =>
    infiniteQueryOptions({
      queryKey: [...mailQueries.all(), 'topics', { showAll }] as const,
      initialPageParam: '',
      queryFn: async ({ pageParam }) =>
        unwrap(
          await api.mail.topics.get({
            query: {
              state: 'open',
              limit: PAGE,
              ...(showAll ? { minImportance: 0 } : {}),
              ...(pageParam ? { cursor: pageParam } : {}),
            },
          }),
        ),
      getNextPageParam: (page) => page.nextCursor ?? undefined,
    }),
  needsMe: () =>
    queryOptions({
      queryKey: [...mailQueries.all(), 'needs-me'] as const,
      queryFn: async () =>
        unwrap(
          await api.mail.topics.get({
            query: { state: 'open', needsMe: 'true', limit: NEEDS_ME_MAX },
          }),
        ),
    }),
  topic: (id: string) =>
    queryOptions({
      queryKey: [...mailQueries.all(), 'topic', id] as const,
      queryFn: async () => unwrap(await api.mail.topics({ id }).get()),
    }),
}
