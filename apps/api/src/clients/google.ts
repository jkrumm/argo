import type { Config } from '../env.js'
import { tracedFetch } from '../lib/traced-fetch.js'
import { GoogleReauthRequired, type GoogleCalendar } from '../ports/productivity.js'
import type { OAuthTokenStore } from './oauth-token-store.js'

export { GoogleReauthRequired }

/** The OAuth client of the Google project: what the consent URL, the code exchange and a refresh send. */
export interface GoogleOAuthApp {
  clientId: string
  clientSecret: string
  redirectUri: string
}

const SCOPES = [
  // openid + email are required to read userinfo for the allowlist check
  // in assertEmailAllowed. Both are basic (non-sensitive) scopes — no
  // Google verification needed.
  'openid',
  'email',
  'https://www.googleapis.com/auth/calendar.readonly',
].join(' ')

const PROVIDER = 'google'
const REFRESH_LEEWAY_MS = 5 * 60 * 1000

interface GoogleTokens {
  accessToken: string
  refreshToken: string
  expiresAt: number // unix ms
}

export function getAuthUrl(state: string, app: GoogleOAuthApp): string {
  const params = new URLSearchParams({
    state,
    client_id: app.clientId,
    redirect_uri: app.redirectUri,
    response_type: 'code',
    scope: SCOPES,
    access_type: 'offline',
    prompt: 'consent',
  })
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`
}

const parseAllowedEmails = (list: string) =>
  list
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0)

async function assertEmailAllowed(
  accessToken: string,
  allowedEmails: readonly string[],
  fetchFn: typeof tracedFetch,
): Promise<void> {
  if (allowedEmails.length === 0) {
    throw new Error('GOOGLE_ALLOWED_EMAIL is empty: no account is authorized, no tokens saved.')
  }
  // OpenID Connect endpoint — works with `openid email` scopes (which are
  // requested in SCOPES above). Returns 401 if the token lacks the scope.
  const res = await fetchFn('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  if (!res.ok) {
    throw new Error(
      `Identity verification failed: userinfo returned ${res.status} ${res.statusText}. ` +
        `Body: ${(await res.text()).slice(0, 200)}`,
    )
  }
  const { email } = (await res.json()) as { email?: string }
  if (!email || !allowedEmails.includes(email.toLowerCase())) {
    throw new Error(
      `Account ${email ?? 'unknown'} is not authorized for this app. ` +
        `Permitted accounts are configured via GOOGLE_ALLOWED_EMAIL.`,
    )
  }
}

export function createCodeExchange({
  app,
  store,
  allowedEmails,
  fetchFn = tracedFetch,
}: {
  app: GoogleOAuthApp
  store: Pick<OAuthTokenStore, 'update'>
  allowedEmails: readonly string[]
  fetchFn?: typeof tracedFetch
}) {
  return async function exchangeCode(code: string): Promise<void> {
    const res = await fetchFn('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: app.clientId,
        client_secret: app.clientSecret,
        redirect_uri: app.redirectUri,
        grant_type: 'authorization_code',
      }),
    })
    if (!res.ok) throw new Error(`Token exchange failed: ${await res.text()}`)
    const data = (await res.json()) as {
      access_token: string
      refresh_token: string
      expires_in: number
    }
    // Verify identity before persisting — protects against an attacker who
    // discovers the OAuth client_id and tries to overwrite our tokens with
    // their own grant.
    await assertEmailAllowed(data.access_token, allowedEmails, fetchFn)
    await store.update<GoogleTokens>(PROVIDER, () => ({
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt: Date.now() + data.expires_in * 1000,
    }))
  }
}

const NOT_AUTHENTICATED = 'Google not authenticated — visit /oauth/google/init in a browser'

export async function refreshAccessToken(
  tokens: GoogleTokens,
  app: GoogleOAuthApp,
  fetchFn: typeof tracedFetch = tracedFetch,
): Promise<GoogleTokens> {
  const res = await fetchFn('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      refresh_token: tokens.refreshToken,
      client_id: app.clientId,
      client_secret: app.clientSecret,
      grant_type: 'refresh_token',
    }),
  })
  if (!res.ok) {
    const body = await res.text()
    // `invalid_grant`: the refresh token expired or was revoked. Anything else (a 5xx, a wrong
    // client secret) a new consent would not fix.
    if (body.includes('invalid_grant')) {
      throw new GoogleReauthRequired(`Token refresh failed: ${body}`)
    }
    throw new Error(`Token refresh failed: ${body}`)
  }
  const data = (await res.json()) as { access_token: string; expires_in: number }
  return {
    accessToken: data.access_token,
    refreshToken: tokens.refreshToken,
    expiresAt: Date.now() + data.expires_in * 1000,
  }
}

const isFresh = (t: GoogleTokens) => Date.now() < t.expiresAt - REFRESH_LEEWAY_MS

/** The access token of the stored grant, refreshed (once at a time) when it has under five minutes left. */
export function createAccessTokenReader({
  app,
  tokenStore,
  fetchFn = tracedFetch,
}: {
  app: GoogleOAuthApp
  tokenStore: Pick<OAuthTokenStore, 'read' | 'refresh'>
  fetchFn?: typeof tracedFetch
}) {
  return async function getValidAccessToken(): Promise<string> {
    const tokens = tokenStore.read<GoogleTokens>(PROVIDER)
    if (!tokens) throw new GoogleReauthRequired(NOT_AUTHENTICATED)
    if (isFresh(tokens)) return tokens.accessToken
    const next = await tokenStore.refresh<GoogleTokens>(PROVIDER, async (current) => {
      if (!current) throw new GoogleReauthRequired(NOT_AUTHENTICATED)
      if (isFresh(current)) return current
      return refreshAccessToken(current, app, fetchFn)
    })
    return next.accessToken
  }
}

// ---------- Gmail label cache ----------

let labelCache: Map<string, string> | null = null

async function getLabelMap(token: string): Promise<Map<string, string>> {
  if (labelCache) return labelCache
  const res = await tracedFetch('https://gmail.googleapis.com/gmail/v1/users/me/labels', {
    headers: { Authorization: `Bearer ${token}` },
  })
  if (!res.ok) return new Map()
  const data = (await res.json()) as {
    labels: Array<{ id: string; name: string }>
  }
  labelCache = new Map(data.labels.map((l) => [l.id, l.name]))
  return labelCache
}

function resolveLabels(ids: string[], map: Map<string, string>): string[] {
  return ids.map((id) => map.get(id) ?? id)
}

// ---------- Gmail ----------

interface GmailMessage {
  id: string
  threadId: string
}

interface GmailMessageDetail {
  id: string
  payload: {
    headers: Array<{ name: string; value: string }>
    parts?: GmailPart[]
    body?: { data?: string; size: number }
    mimeType: string
  }
  snippet: string
  labelIds: string[]
}

interface GmailPart {
  mimeType: string
  body: { data?: string; attachmentId?: string; size: number }
  parts?: GmailPart[]
  filename?: string
}

function getHeader(headers: Array<{ name: string; value: string }>, name: string): string {
  return headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? ''
}

function parseAddress(raw: string): { name: string; email: string } {
  const match = raw.match(/^(.+?)\s*<([^>]+)>$/)
  if (match) return { name: match[1]!.trim(), email: match[2]!.trim() }
  return { name: '', email: raw.trim() }
}

function parseAddressList(raw: string): Array<{ name: string; email: string }> {
  return raw
    .split(',')
    .map((s) => parseAddress(s.trim()))
    .filter((a) => a.email)
}

function decodeBase64Url(data: string): string {
  return Buffer.from(data.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf-8')
}

function stripHtml(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function extractBodyAndAttachments(payload: GmailMessageDetail['payload']): {
  body: string
  attachments: Array<{ filename: string; mimeType: string; size: number }>
} {
  const attachments: Array<{
    filename: string
    mimeType: string
    size: number
  }> = []

  function findBody(parts: GmailPart[] | undefined, mime: string): string | null {
    if (!parts) return null
    for (const part of parts) {
      if (part.mimeType === mime && part.body.data) return decodeBase64Url(part.body.data)
      if (part.mimeType.startsWith('multipart/')) {
        const found = findBody(part.parts, mime)
        if (found) return found
      }
    }
    return null
  }

  function collectAttachments(parts: GmailPart[] | undefined): void {
    if (!parts) return
    for (const part of parts) {
      if (part.filename && part.body.attachmentId) {
        attachments.push({
          filename: part.filename,
          mimeType: part.mimeType,
          size: part.body.size,
        })
      }
      if (part.parts) collectAttachments(part.parts)
    }
  }

  let body = ''
  if (payload.parts) {
    const plain = findBody(payload.parts, 'text/plain')
    if (plain) {
      body = plain
    } else {
      const html = findBody(payload.parts, 'text/html')
      body = html ? stripHtml(html) : ''
    }
    collectAttachments(payload.parts)
  } else if (payload.body?.data) {
    const raw = decodeBase64Url(payload.body.data)
    body = payload.mimeType === 'text/html' ? stripHtml(raw) : raw
  }

  return { body, attachments }
}

export interface EmailListItem {
  id: string
  subject: string
  from: { name: string; email: string }
  to: Array<{ name: string; email: string }>
  date: string
  snippet: string
  isRead: boolean
  labels: string[]
  hasAttachments: boolean
}

export interface EmailDetail extends EmailListItem {
  body: string
  attachments: Array<{ filename: string; mimeType: string; size: number }>
}

export async function listEmails(
  getValidAccessToken: () => Promise<string>,
  params: {
    days?: number
    maxResults?: number
    query?: string
    label?: string
    unread?: boolean
    important?: boolean
    starred?: boolean
    excludeCategories?: string[]
    scope?: 'inbox' | 'all'
  },
): Promise<EmailListItem[]> {
  const token = await getValidAccessToken()
  const labelMap = await getLabelMap(token)
  const maxResults = params.maxResults ?? 50
  // Default to "all" when filtering by label (archived emails are common for user labels)
  const scope = params.scope ?? (params.label ? 'all' : 'inbox')

  // For scope=all without explicit days, skip date filter (label archives can be very old)
  const applyDays = scope === 'inbox' || params.days !== null
  const days = params.days ?? 7

  let q = ''
  if (applyDays) {
    const after = Math.floor((Date.now() - days * 86400 * 1000) / 1000)
    q += `after:${after}`
  }
  if (scope === 'inbox') {
    const excluded = ['spam', 'promotions', 'forums', ...(params.excludeCategories ?? [])]
    q += ' in:inbox'
    for (const cat of new Set(excluded)) q += ` -category:${cat}`
  }
  if (params.label) q += ` label:${params.label}`
  if (params.unread) q += ' is:unread'
  if (params.important) q += ' is:important'
  if (params.starred) q += ' is:starred'
  if (params.query) q += ` ${params.query}`

  const listRes = await tracedFetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=${maxResults}&q=${encodeURIComponent(q)}`,
    { headers: { Authorization: `Bearer ${token}` } },
  )
  if (!listRes.ok) throw new Error(`Gmail list failed: ${await listRes.text()}`)
  const listData = (await listRes.json()) as { messages?: GmailMessage[] }
  if (!listData.messages?.length) return []

  const details = await Promise.all(
    listData.messages.map(async (m) => {
      const r = await tracedFetch(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages/${m.id}?format=metadata` +
          `&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject&metadataHeaders=Date`,
        { headers: { Authorization: `Bearer ${token}` } },
      )
      if (!r.ok) return null
      return r.json() as Promise<GmailMessageDetail>
    }),
  )

  return details
    .filter((d): d is GmailMessageDetail => d !== null)
    .map((d) => {
      const h = d.payload.headers
      return {
        id: d.id,
        subject: getHeader(h, 'Subject'),
        from: parseAddress(getHeader(h, 'From')),
        to: parseAddressList(getHeader(h, 'To')),
        date: getHeader(h, 'Date'),
        snippet: d.snippet,
        isRead: !d.labelIds.includes('UNREAD'),
        labels: resolveLabels(d.labelIds, labelMap),
        hasAttachments: d.labelIds.includes('HAS_ATTACHMENT'),
      }
    })
}

export async function getEmail(
  getValidAccessToken: () => Promise<string>,
  id: string,
): Promise<EmailDetail> {
  const token = await getValidAccessToken()
  const [res, labelMap] = await Promise.all([
    tracedFetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=full`, {
      headers: { Authorization: `Bearer ${token}` },
    }),
    getLabelMap(token),
  ])
  if (!res.ok) throw new Error(`Gmail get failed: ${await res.text()}`)
  const d = (await res.json()) as GmailMessageDetail
  const h = d.payload.headers
  const { body, attachments } = extractBodyAndAttachments(d.payload)

  return {
    id: d.id,
    subject: getHeader(h, 'Subject'),
    from: parseAddress(getHeader(h, 'From')),
    to: parseAddressList(getHeader(h, 'To')),
    date: getHeader(h, 'Date'),
    snippet: d.snippet,
    isRead: !d.labelIds.includes('UNREAD'),
    labels: resolveLabels(d.labelIds, labelMap),
    hasAttachments: d.labelIds.includes('HAS_ATTACHMENT'),
    body,
    attachments,
  }
}

// ---------- Calendar ----------

interface CalendarListEntry {
  id: string
  summary: string
  primary?: boolean
}

interface CalendarEvent {
  id: string
  summary?: string
  status?: string
  start: { dateTime?: string; date?: string }
  end: { dateTime?: string; date?: string }
  location?: string
  organizer?: { displayName?: string; email?: string }
  attendees?: Array<{
    displayName?: string
    email?: string
    responseStatus?: string
  }>
  hangoutLink?: string
  conferenceData?: {
    entryPoints?: Array<{ entryPointType: string; uri: string }>
  }
}

function extractVideoLink(event: CalendarEvent): string | undefined {
  if (event.hangoutLink) return event.hangoutLink
  return event.conferenceData?.entryPoints?.find((e) => e.entryPointType === 'video')?.uri
}

export interface CalendarEventItem {
  id: string
  title: string
  start: string
  end: string
  isAllDay: boolean
  isCancelled: boolean
  location?: string
  organizer?: { name: string; email: string }
  attendees: Array<{ name: string; email: string; status: string }>
  calendarName: string
  videoLink?: string
}

const CALENDAR_LIST_TTL_MS = 60 * 60 * 1000

export function createCalendarEventLister({
  getToken,
  fetchFn = tracedFetch,
  now = Date.now,
}: {
  getToken: () => Promise<string>
  fetchFn?: typeof tracedFetch
  now?: () => number
}) {
  // The set of calendars rarely changes; the events themselves are never cached.
  let cached: { calendars: CalendarListEntry[]; expiresAt: number } | null = null

  async function listCalendars(token: string): Promise<CalendarListEntry[]> {
    if (cached && now() < cached.expiresAt) return cached.calendars
    const res = await fetchFn('https://www.googleapis.com/calendar/v3/users/me/calendarList', {
      headers: { Authorization: `Bearer ${token}` },
    })
    if (res.status === 401) throw new GoogleReauthRequired('Calendar list answered 401')
    if (!res.ok) throw new Error(`Calendar list failed: ${await res.text()}`)
    const data = (await res.json()) as { items?: CalendarListEntry[] }
    cached = { calendars: data.items ?? [], expiresAt: now() + CALENDAR_LIST_TTL_MS }
    return cached.calendars
  }

  return async function listEvents(days: number = 30, from?: Date): Promise<CalendarEventItem[]> {
    const token = await getToken()
    const calendars = await listCalendars(token)
    return fetchCalendarEvents({ token, calendars, days, from, fetchFn })
  }
}

export type GoogleConfig = Pick<
  Config,
  'GOOGLE_CLIENT_ID' | 'GOOGLE_CLIENT_SECRET' | 'GOOGLE_OAUTH_REDIRECT_URI' | 'GOOGLE_ALLOWED_EMAIL'
>

/** The `GoogleCalendar` port over Google's OAuth and Calendar APIs, with the grant kept in `tokenStore`. */
export function createGoogleCalendar({
  config,
  tokenStore,
  fetchFn = tracedFetch,
}: {
  config: GoogleConfig
  tokenStore: OAuthTokenStore
  fetchFn?: typeof tracedFetch
}): GoogleCalendar {
  const app: GoogleOAuthApp = {
    clientId: config.GOOGLE_CLIENT_ID,
    clientSecret: config.GOOGLE_CLIENT_SECRET,
    redirectUri: config.GOOGLE_OAUTH_REDIRECT_URI,
  }
  return {
    authUrl: (state) => getAuthUrl(state, app),
    exchangeCode: createCodeExchange({
      app,
      store: tokenStore,
      allowedEmails: parseAllowedEmails(config.GOOGLE_ALLOWED_EMAIL),
      fetchFn,
    }),
    listEvents: createCalendarEventLister({
      getToken: createAccessTokenReader({ app, tokenStore, fetchFn }),
      fetchFn,
    }),
  }
}

async function fetchCalendarEvents({
  token,
  calendars,
  days,
  from,
  fetchFn,
}: {
  token: string
  calendars: CalendarListEntry[]
  days: number
  from: Date | undefined
  fetchFn: typeof tracedFetch
}): Promise<CalendarEventItem[]> {
  const start = from ?? new Date()
  const timeMin = start.toISOString()
  const timeMax = new Date(start.getTime() + days * 86400 * 1000).toISOString()

  const allEvents: CalendarEventItem[] = []

  await Promise.all(
    calendars.map(async (cal) => {
      const params = new URLSearchParams({
        timeMin,
        timeMax,
        singleEvents: 'true',
        orderBy: 'startTime',
        maxResults: '250',
      })
      const evRes = await fetchFn(
        `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(cal.id)}/events?${params.toString()}`,
        { headers: { Authorization: `Bearer ${token}` } },
      )
      // A revoked grant must not read as an empty calendar (the list above is cached for an hour).
      if (evRes.status === 401) throw new GoogleReauthRequired('Calendar events answered 401')
      if (!evRes.ok) return
      const evData = (await evRes.json()) as { items: CalendarEvent[] }
      for (const ev of evData.items ?? []) {
        const isAllDay = Boolean(ev.start.date && !ev.start.dateTime)
        const videoLink = extractVideoLink(ev)
        allEvents.push({
          id: ev.id,
          title: ev.summary ?? '(no title)',
          start: ev.start.dateTime ?? ev.start.date ?? '',
          end: ev.end.dateTime ?? ev.end.date ?? '',
          isAllDay,
          // `showDeleted` is off, so a cancelled event only appears here as a cancelled instance.
          isCancelled: ev.status === 'cancelled',
          ...(ev.location !== undefined ? { location: ev.location } : {}),
          ...(ev.organizer?.email
            ? { organizer: { name: ev.organizer.displayName ?? '', email: ev.organizer.email } }
            : {}),
          attendees: (ev.attendees ?? []).map((a) => ({
            name: a.displayName ?? '',
            email: a.email ?? '',
            status: a.responseStatus ?? 'unknown',
          })),
          calendarName: cal.summary,
          ...(videoLink !== undefined ? { videoLink } : {}),
        })
      }
    }),
  )

  return allEvents.toSorted((a, b) => a.start.localeCompare(b.start))
}
