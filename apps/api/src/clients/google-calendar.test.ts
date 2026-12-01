import { describe, expect, test } from 'bun:test'
import type { tracedFetch } from '../lib/traced-fetch.js'
import { createCalendarEventLister, GoogleReauthRequired } from './google.js'

function setup() {
  const requests: string[] = []
  let clock = 0
  const fetchFn = (async (input) => {
    const url = String(input as unknown)
    requests.push(url.includes('/calendarList') ? 'list' : 'events')
    const items = url.includes('/calendarList') ? [{ id: 'a', summary: 'A' }] : []
    return Response.json({ items })
  }) as typeof tracedFetch
  const list = createCalendarEventLister({
    getToken: async () => 'token',
    fetchFn,
    now: () => clock,
  })
  const count = (kind: string) => requests.filter((r) => r === kind).length
  return { list, count, advance: (ms: number) => void (clock += ms) }
}

describe('listCalendarEvents', () => {
  test('asks for a new consent when the events answer 401, not for an empty calendar', async () => {
    const fetchFn = (async (input) =>
      String(input as unknown).includes('/calendarList')
        ? Response.json({ items: [{ id: 'a', summary: 'A' }] })
        : new Response('revoked', { status: 401 })) as typeof tracedFetch
    const list = createCalendarEventLister({ getToken: async () => 'token', fetchFn })
    await expect(list()).rejects.toBeInstanceOf(GoogleReauthRequired)
  })

  test('asks for the calendar list once within an hour, for the events every time', async () => {
    const t = setup()
    await t.list()
    t.advance(60 * 60 * 1000 - 1)
    await t.list()
    expect(t.count('list')).toBe(1)
    expect(t.count('events')).toBe(2)
  })

  test('asks again after an hour', async () => {
    const t = setup()
    await t.list()
    t.advance(60 * 60 * 1000)
    await t.list()
    expect(t.count('list')).toBe(2)
  })
})
