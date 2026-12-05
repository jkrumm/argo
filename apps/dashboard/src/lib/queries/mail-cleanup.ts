/**
 * The Mail cleanup page's data: the mail core's `/cleanup/*` through argo's owner-gated proxy (`/mail/cleanup/*`,
 * `docs/api/mail.md`). Plain fetch, not Eden: the proxy is a relay outside the spec. Every call sends the bearer and
 * the owner key. Every field that came from mail is untrusted text: React escapes it, nothing renders it as HTML.
 */
import { queryOptions } from '@tanstack/react-query'
import { apiBase } from '../api-base'
import { getToken, useAuthStore } from '../auth'
import { shotFetcher, shotState } from '../shot-state'

export type Kind = 'sender' | 'list'
export type ReportOrder = 'count' | 'size' | 'last'
export type BatchAction = 'trash' | 'unsubscribe' | 'trash_unsubscribe'
export type RuleAction = BatchAction | 'keep'
export type UnsubscribeOffer = 'one_click' | 'link' | 'mailto' | 'none'
export type BatchStatus = 'proposed' | 'running' | 'executed' | 'failed' | 'dismissed'

export type ReportRow = {
  account: string
  kind: Kind
  key: string
  messages: number
  bytes: number
  firstDate: string | null
  lastDate: string | null
  unread: number
  unreadShare: number
  lastReplyAt: string | null
  unsubscribe: UnsubscribeOffer
  sampleSubjects: string[]
  rule: { id: number; action: RuleAction; archive: boolean } | null
}

export type Batch = {
  id: number
  account: string
  kind: Kind
  key: string
  action: BatchAction
  status: BatchStatus
  count: number
  sample: { id: number; subject: string; date: string | null }[]
  unsubscribe: UnsubscribeOffer
  proposedBy: string
  executedBy: string | null
  trashed: number
  failed: number
  unsubscribeStatus: string | null
  error: string | null
  createdAt: string
  executedAt: string | null
}

export type Rule = {
  id: number
  account: string
  kind: Kind
  key: string
  action: RuleAction
  archive: boolean
  createdBy: string
  createdAt: string
}

export type Target = { account: string; kind: Kind; key: string }

/** `status` is what the router reads: a 401 (the bearer) signs the browser out. */
export class CleanupError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = 'CleanupError'
  }
}

const textOf = (body: unknown, field: 'error' | 'detail'): string | undefined => {
  if (typeof body !== 'object' || body === null) return undefined
  const value = (body as Record<string, unknown>)[field]
  return typeof value === 'string' ? value : undefined
}

export function cleanupFailure(status: number, body: unknown): CleanupError {
  const code = textOf(body, 'error')
  if (code === 'owner_key_required') return new CleanupError(status, 'The owner key was refused.')
  if (code === 'cleanup_unavailable')
    return new CleanupError(status, 'Cleanup is not configured on this server.')
  return new CleanupError(status, textOf(body, 'detail') ?? `The request failed (${status}).`)
}

async function request<T>(path: string, init: { method?: string; body?: unknown } = {}) {
  const token = getToken()
  const ownerKey = useAuthStore.getState().ownerKey
  const response = await shotFetcher(shotState())(`${apiBase}/mail/cleanup/${path}`, {
    method: init.method ?? 'GET',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(ownerKey ? { 'X-Argo-Owner-Key': ownerKey } : {}),
      ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  })
  const body: unknown = await response.json().catch(() => null)
  if (response.ok && body !== null) return body as T
  if (ownerKey && textOf(body, 'error') === 'owner_key_required')
    useAuthStore.getState().refuseOwnerKey(ownerKey)
  throw cleanupFailure(response.status, body)
}

const REPORT_LIMIT = 50
const BATCH_LIMIT = 100
const NEW_SENDER_DAYS = 7

export const cleanupQueries = {
  all: () => ['mail-cleanup'] as const,
  /** The core's limit is per account, so the account filter is applied to what this answers. */
  report: (kind: Kind, order: ReportOrder) =>
    queryOptions({
      queryKey: [...cleanupQueries.all(), 'report', { kind, order }] as const,
      queryFn: async () =>
        (
          await request<{ rows: ReportRow[] }>(
            `report?kind=${kind}&order=${order}&limit=${REPORT_LIMIT}`,
          )
        ).rows,
    }),
  newSenders: () =>
    queryOptions({
      queryKey: [...cleanupQueries.all(), 'new-senders'] as const,
      queryFn: async () =>
        (await request<{ rows: ReportRow[] }>(`new-senders?days=${NEW_SENDER_DAYS}`)).rows,
    }),
  /** Open proposals on their own, so older results never push one off the list. */
  proposals: () =>
    queryOptions({
      queryKey: [...cleanupQueries.all(), 'batches', 'proposed'] as const,
      queryFn: async () =>
        (await request<{ batches: Batch[] }>(`batches?status=proposed&limit=${BATCH_LIMIT}`))
          .batches,
    }),
  /** Every batch but the open ones, newest first; polled while one runs. */
  results: () =>
    queryOptions({
      queryKey: [...cleanupQueries.all(), 'batches', 'results'] as const,
      queryFn: async () =>
        (await request<{ batches: Batch[] }>(`batches?limit=${BATCH_LIMIT}`)).batches.filter(
          (batch) => batch.status !== 'proposed',
        ),
      refetchInterval: (query) =>
        query.state.data?.some((batch) => batch.status === 'running') ? 2000 : false,
    }),
  batch: (id: number) =>
    queryOptions({
      queryKey: [...cleanupQueries.all(), 'batch', id] as const,
      queryFn: () => request<Batch>(`batches/${id}`),
      refetchInterval: (query) => (query.state.data?.status === 'running' ? 1000 : false),
    }),
  rules: () =>
    queryOptions({
      queryKey: [...cleanupQueries.all(), 'rules'] as const,
      queryFn: async () => (await request<{ rules: Rule[] }>('rules')).rules,
    }),
}

/** Stores a batch with its preview frozen; nothing moves until `executeBatch`. */
export const proposeBatch = ({ account, kind, key, action }: Target & { action: BatchAction }) =>
  request<Batch>('proposals', { method: 'POST', body: { account, kind, key, action } })

/** The owner's click: trashes and unsubscribes real mail. */
export const executeBatch = (id: number) =>
  request<Batch>(`batches/${id}/execute`, { method: 'POST' })

export const dismissBatch = (id: number) =>
  request<Batch>(`batches/${id}/dismiss`, { method: 'POST' })

export const keepTarget = ({ account, kind, key }: Target) =>
  request<Rule>('rules', { method: 'POST', body: { account, kind, key, action: 'keep' } })

export const setRuleArchive = ({ id, archive }: { id: number; archive: boolean }) =>
  request<Rule>(`rules/${id}`, { method: 'PATCH', body: { archive } })

export const deleteRule = (id: number) => request<{ ok: true }>(`rules/${id}`, { method: 'DELETE' })
