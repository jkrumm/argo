import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query'
import { unwrap } from 'basalt-ui'
import { api } from '../eden'

const PAGE = 50
/** The window of the needs-you count and the tier counts; the one the topics' "needs you" mark uses. */
const DIGEST_DAYS = 30

export const mailQueries = {
  all: () => ['mail'] as const,
  /** Open topics as the mail core ranks them; `showAll` adds the low-importance ones. */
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
  /** Mail per triage tier and the topics that need the owner, over the last ${DIGEST_DAYS} days. */
  digest: () =>
    queryOptions({
      queryKey: [...mailQueries.all(), 'digest'] as const,
      queryFn: async () => unwrap(await api.mail.digest.get({ query: { days: DIGEST_DAYS } })),
    }),
  topic: (id: string) =>
    queryOptions({
      queryKey: [...mailQueries.all(), 'topic', id] as const,
      queryFn: async () => unwrap(await api.mail.topics({ id }).get()),
    }),
}
