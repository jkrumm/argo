import { describe, it, expect } from 'bun:test'
import { createApp } from '../app.js'
import type { ChatMessage } from '../clients/m365.js'
import { FAKE_API_SECRET, fakeDeps, fakeLabelsStore, fakeM365 } from '../ports/fakes.js'
import { M365UpstreamError } from '../ports/productivity.js'

const app = createApp(fakeDeps())
const AUTH = { Authorization: `Bearer ${FAKE_API_SECRET}` }

// The Graph calls answer from the fake `M365` port (ports/fakes.ts); the real ones are exercised
// manually via apps/api/scripts/m365-smoke-*.ts.

describe('GET /m365/calendar/upcoming — auth', () => {
  it('rejects missing bearer with 401', async () => {
    const res = await app.handle(new Request('http://localhost/m365/calendar/upcoming'))
    expect(res.status).toBe(401)
  })

  it('rejects wrong bearer with 401', async () => {
    const res = await app.handle(
      new Request('http://localhost/m365/calendar/upcoming', {
        headers: { Authorization: 'Bearer not-the-real-secret' },
      }),
    )
    expect(res.status).toBe(401)
  })
})

describe('GET /m365/calendar/upcoming — from', () => {
  const get = (query: string) =>
    app.handle(new Request(`http://localhost/m365/calendar/upcoming${query}`, { headers: AUTH }))

  it('rejects a malformed from with 422', async () => {
    expect((await get('?from=yesterday')).status).toBe(422)
    expect((await get('?from=2026-13-45')).status).toBe(422)
    expect((await get('?from=2026-10-12Tnope')).status).toBe(422)
  })

  it('rejects a date that rolls over and a datetime without an offset', async () => {
    expect((await get('?from=2026-02-31')).status).toBe(422)
    expect((await get('?from=2026-10-12T00:00:00')).status).toBe(422)
  })

  it('accepts an explicit offset', async () => {
    expect((await get('?from=2026-10-12T00:00:00%2B02:00')).status).not.toBe(422)
  })

  it('accepts an ISO date and an ISO datetime (validation passes; upstream decides the rest)', async () => {
    expect((await get('?from=2026-10-12')).status).not.toBe(422)
    expect((await get('?from=2026-10-12T00:00:00.000Z&days=7')).status).not.toBe(422)
  })

  it('keeps the days cap', async () => {
    expect((await get('?from=2026-10-12&days=61')).status).toBe(422)
  })
})

const message = (id: string, createdAt: string): ChatMessage => ({
  id,
  createdAt,
  lastModifiedAt: null,
  from: { name: 'Ada', email: null },
  subject: null,
  importance: 'normal',
  bodyText: `text ${id}`,
  bodyHtml: '<p>secret html</p>',
  webUrl: null,
  attachments: [],
  replyCount: 0,
  isSystem: false,
})

function setup(overrides: Parameters<typeof fakeM365>[0] = {}) {
  const m365 = fakeM365(overrides)
  const m365Labels = fakeLabelsStore()
  const handle = createApp(fakeDeps({ m365, m365Labels })).handle
  const send = (
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = AUTH,
  ) =>
    handle(
      new Request(`http://localhost/m365${path}`, {
        method,
        headers: {
          ...headers,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    )
  return { m365, m365Labels, send }
}

describe('GET /m365/calendar/upcoming — answers', () => {
  it('passes the window to the port and answers its events', async () => {
    const t = setup({
      listUpcomingCalendarEvents: async () => [
        {
          id: 'e1',
          title: 'Standup',
          start: '2026-10-12T08:00:00.000Z',
          end: '2026-10-12T08:15:00.000Z',
          isAllDay: false,
          isCancelled: false,
          isOnlineMeeting: false,
          attendees: [],
        },
      ],
    })
    const res = await t.send('GET', '/calendar/upcoming?days=3&from=2026-10-12')
    expect(res.status).toBe(200)
    expect(((await res.json()) as Array<{ id: string }>).map((e) => e.id)).toEqual(['e1'])
  })

  it('answers 503 with the upstream message when the port fails', async () => {
    const t = setup({
      listUpcomingCalendarEvents: async () => {
        throw new Error('M365 not authenticated')
      },
    })
    const res = await t.send('GET', '/calendar/upcoming')
    expect(res.status).toBe(503)
    expect(await res.text()).toBe('M365 not authenticated')
  })
})

describe('GET /m365/teams/:teamId/channels', () => {
  it('answers 404 only for an upstream 404', async () => {
    const failing = (error: Error) =>
      setup({
        listTeamChannels: async () => {
          throw error
        },
      }).send('GET', '/teams/t1/channels')
    expect((await failing(new M365UpstreamError(404, 'gone'))).status).toBe(404)
    expect((await failing(new M365UpstreamError(500, 'boom'))).status).toBe(503)
    expect((await failing(new Error('network'))).status).toBe(503)
  })
})

describe('GET /m365/chats/:chatId/messages', () => {
  it('passes top and includeSystem on, with their defaults', async () => {
    const t = setup()
    await t.send('GET', '/chats/chat-1/messages')
    await t.send('GET', '/chats/chat-1/messages?top=7&includeSystem=true')
    expect(t.m365.calls).toEqual([
      ['listChatMessages', { chatId: 'chat-1', top: 20, includeSystem: false }],
      ['listChatMessages', { chatId: 'chat-1', top: 7, includeSystem: true }],
    ])
  })
})

describe('labels', () => {
  const label = { sourceId: 'chat:c1', kind: 'chat', label: 'alerts' }

  it('stores, lists, renames and deletes a label and its tag', async () => {
    const t = setup()
    const saved = await t.send('POST', '/labels', { ...label, displayName: 'Ops' })
    expect(saved.status).toBe(200)
    expect(await saved.json()).toMatchObject({ ...label, displayName: 'Ops', notes: null })

    const listed = (await (await t.send('GET', '/labels?label=alerts')).json()) as {
      labels: unknown[]
    }
    expect(listed.labels).toHaveLength(1)

    const renamed = await t.send('PATCH', '/tags/alerts', { to: 'infra' })
    expect(renamed.status).toBe(200)
    expect(await renamed.json()).toEqual({ updated: 1 })
    expect(
      ((await (await t.send('GET', '/labels?label=infra')).json()) as { labels: unknown[] }).labels,
    ).toHaveLength(1)

    expect((await t.send('DELETE', '/tags/infra')).status).toBe(200)
    expect((await t.send('DELETE', '/tags/infra')).status).toBe(404)
  })

  it('answers 404 for an unknown source', async () => {
    expect((await setup().send('DELETE', '/labels/chat:nope')).status).toBe(404)
  })
})

describe('GET /m365/important', () => {
  it('merges the labeled sources newest first, drops bodyHtml and survives a failing source', async () => {
    const t = setup({
      listChatMessages: async ({ chatId }) => {
        if (chatId === 'broken') throw new Error('revoked')
        return [message('old', '2026-10-01T00:00:00Z')]
      },
      listChannelMessages: async ({ teamId, channelId }) => [
        message(`${teamId}-${channelId}`, '2026-10-02T00:00:00Z'),
      ],
    })
    for (const sourceId of ['chat:c1', 'chat:broken', 'channel:t1:ch1']) {
      await t.m365Labels.upsertLabel({
        sourceId,
        kind: sourceId.startsWith('chat') ? 'chat' : 'channel',
        label: 'alerts',
        displayName: null,
        notes: null,
      })
    }
    const res = await t.send('GET', '/important?label=alerts')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { messages: Array<{ message: Record<string, unknown> }> }
    expect(body.messages.map((m) => m.message['id'])).toEqual(['t1-ch1', 'old'])
    expect(body.messages.every((m) => !('bodyHtml' in m.message))).toBe(true)
  })

  it('answers 503 when the labels cannot be read', async () => {
    const t = setup()
    t.m365Labels.listLabels = () => {
      throw new Error('disk')
    }
    expect((await t.send('GET', '/important')).status).toBe(503)
  })
})

describe('POST /m365/seed', () => {
  // The body m365-bootstrap.ts posts: the tokens it wrote locally, nothing else.
  const bootstrapBody = {
    clientId: 'client',
    accessToken: 'access',
    refreshToken: 'refresh',
    expiresAt: 1_900_000_000_000,
    scope: 'offline_access User.Read',
  }

  it('hands the bootstrap script’s body to the port', async () => {
    const t = setup()
    const res = await t.send('POST', '/seed', bootstrapBody)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(t.m365.calls).toEqual([['seedTokens', bootstrapBody]])
  })

  it('needs the bearer and a complete body', async () => {
    const t = setup()
    expect((await t.send('POST', '/seed', bootstrapBody, {})).status).toBe(401)
    expect((await t.send('POST', '/seed', { clientId: 'client' })).status).toBe(422)
    expect(t.m365.calls).toEqual([])
  })
})
