import { describe, expect, test } from 'bun:test'
import { createHardcover } from './hardcover.js'

type Call = { query: string; variables: Record<string, unknown>; authorization: string | null }

/** A fetch that answers each GraphQL call from `answer` and records what was sent. */
function graphql(answer: (call: Call) => unknown, status = 200) {
  const calls: Call[] = []
  const fetchImpl = async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(init?.body as string) as {
      query: string
      variables: Record<string, unknown>
    }
    const call = {
      ...body,
      authorization: new Headers(init?.headers).get('authorization'),
    }
    calls.push(call)
    return new Response(JSON.stringify(answer(call)), { status })
  }
  return { calls, fetchImpl }
}

const rawUserBook = (id: number) => ({
  id,
  book_id: id + 1000,
  status_id: 2,
  rating: null,
  review_raw: null,
  has_review: false,
  first_read_date: null,
  last_read_date: null,
  first_started_reading_date: '2026-02-01',
  date_added: '2026-01-01',
  updated_at: '2026-02-02T00:00:00Z',
  edition_id: null,
  book: {
    id: id + 1000,
    title: `Book ${id}`,
    subtitle: null,
    slug: `book-${id}`,
    headline: null,
    pages: 300,
    release_year: 2001,
    description: null,
    cached_image: { url: 'https://img.example/c.jpg' },
    contributions: [{ author: { name: 'Frank Herbert' } }, { author: null }],
    cached_tags: { Genre: [{ tag: 'Fantasy', tagSlug: 'fantasy' }] },
    rating: 4.1,
    ratings_count: 12,
  },
  user_book_reads: [],
})

describe('createHardcover', () => {
  test('myShelf pages by 50 until an underfull page and normalizes each row', async () => {
    const { calls, fetchImpl } = graphql(({ variables }) => ({
      data: {
        me: [
          {
            user_books: Array.from({ length: variables['offset'] === 0 ? 50 : 3 }, (_, i) =>
              rawUserBook((variables['offset'] as number) + i),
            ),
          },
        ],
      },
    }))
    const shelf = await createHardcover({ apiKey: 'k', fetchImpl }).myShelf()

    expect(shelf).toHaveLength(53)
    expect(calls.map((c) => c.variables)).toEqual([
      { limit: 50, offset: 0 },
      { limit: 50, offset: 50 },
    ])
    expect(calls[0]?.authorization).toBe('Bearer k')
    expect(shelf[0]).toMatchObject({
      hardcoverUserBookId: 0,
      hardcoverBookId: 1000,
      statusId: 2,
      title: 'Book 0',
      slug: 'book-0',
      coverUrl: 'https://img.example/c.jpg',
      genres: ['Fantasy'],
      communityRating: 4.1,
      firstStartedReadingDate: '2026-02-01',
    })
    expect(shelf[0]?.authors).toEqual(['Frank Herbert'])
  })

  test('a shelf with no books is an empty list', async () => {
    const { fetchImpl } = graphql(() => ({ data: { me: [{ user_books: [] }] } }))
    expect(await createHardcover({ apiKey: 'k', fetchImpl }).myShelf()).toEqual([])
  })

  test('searchBook sends title and author as one query and keeps numeric ids only', async () => {
    const { calls, fetchImpl } = graphql(() => ({
      data: {
        search: {
          results: {
            hits: [
              { document: { id: '7', title: 'Dune', author_names: ['Frank Herbert'] } },
              { document: { id: 'not-a-number', title: 'Junk' } },
            ],
          },
        },
      },
    }))
    const hardcover = createHardcover({ apiKey: 'k', fetchImpl })
    const hits = await hardcover.searchBook({ title: 'Dune', author: 'Frank Herbert' })

    expect(calls[0]?.variables).toEqual({ q: 'Dune Frank Herbert', perPage: 5 })
    expect(hits.map((h) => [h.hardcoverBookId, h.title])).toEqual([[7, 'Dune']])
    expect(await hardcover.searchBook({ title: '  ' })).toEqual([])
    expect(calls).toHaveLength(1)
  })

  test('fetchBook is null for an unknown id', async () => {
    const { fetchImpl } = graphql(() => ({ data: { books: [] } }))
    expect(await createHardcover({ apiKey: 'k', fetchImpl }).fetchBook(5)).toBeNull()
  })

  test('a write that Hardcover refuses throws its error', async () => {
    const { fetchImpl } = graphql(() => ({
      data: { update_user_book: { id: null, error: 'nope' } },
    }))
    const hardcover = createHardcover({ apiKey: 'k', fetchImpl })
    await expect(hardcover.updateUserBook(1, { status_id: 3 })).rejects.toThrow(
      'hardcover update_user_book → nope',
    )
  })

  test('insertUserBook returns the new id', async () => {
    const { fetchImpl } = graphql(() => ({ data: { insert_user_book: { id: 77, error: null } } }))
    const id = await createHardcover({ apiKey: 'k', fetchImpl }).insertUserBook({
      book_id: 1,
      status_id: 2,
    })
    expect(id).toBe(77)
  })

  test('an HTTP error and a GraphQL error both throw; an empty key throws before any request', async () => {
    const http = graphql(() => ({}), 502)
    await expect(
      createHardcover({ apiKey: 'k', fetchImpl: http.fetchImpl }).myShelf(),
    ).rejects.toThrow('hardcover GraphQL → 502')
    const gqlError = graphql(() => ({ errors: [{ message: 'bad' }] }))
    await expect(
      createHardcover({ apiKey: 'k', fetchImpl: gqlError.fetchImpl }).fetchBook(1),
    ).rejects.toThrow('hardcover GraphQL errors: bad')

    const none = graphql(() => ({}))
    await expect(
      createHardcover({ apiKey: '', fetchImpl: none.fetchImpl }).myShelf(),
    ).rejects.toThrow('HARDCOVER_API_KEY not configured')
    expect(none.calls).toHaveLength(0)
  })
})
