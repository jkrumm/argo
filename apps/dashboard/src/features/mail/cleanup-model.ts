/** Words and numbers of the Mail cleanup page. */
import type {
  Batch,
  BatchAction,
  ReportOrder,
  ReportRow,
  UnsubscribeOffer,
} from '../../lib/queries/mail-cleanup'

export const ACTION_LABEL: Record<BatchAction, string> = {
  trash: 'Trash all',
  unsubscribe: 'Unsubscribe',
  trash_unsubscribe: 'Unsubscribe and trash',
}

export const OFFER_LABEL: Record<UnsubscribeOffer, string> = {
  one_click: 'one-click',
  link: 'link only',
  mailto: 'mailto only',
  none: 'none',
}

export const ruleLabel = (action: string) => action.replaceAll('_', ' ')

export const megabytes = (bytes: number) => `${(bytes / 1_048_576).toFixed(1)} MB`

export const percent = (share: number) => `${Math.round(share * 100)}%`

export function proposalSentence(open: number): string {
  if (open === 0) return 'No batch waits for your approval.'
  return open === 1 ? '1 batch waits for your approval.' : `${open} batches wait for your approval.`
}

/** The accounts the rows name, with the stored choice kept so the filter can always be undone. */
export function accountOptions(rows: readonly { account: string }[], chosen: string) {
  const accounts = new Set(rows.map((row) => row.account))
  if (chosen) accounts.add(chosen)
  return [
    { value: '', label: 'All' },
    ...[...accounts].toSorted().map((value) => ({ value, label: value })),
  ]
}

export const ofAccount = <T extends { account: string }>(rows: T[] | undefined, account: string) =>
  account ? rows?.filter((row) => row.account === account) : rows

type Ranked = Pick<ReportRow, 'messages' | 'bytes' | 'lastDate'>

/** The core ranks within one account; this ranks the accounts' rows together, the largest or newest first. */
export function ranked<T extends Ranked>(rows: T[] | undefined, order: ReportOrder) {
  const compare: Record<ReportOrder, (a: T, b: T) => number> = {
    count: (a, b) => b.messages - a.messages,
    size: (a, b) => b.bytes - a.bytes,
    last: (a, b) => (b.lastDate ?? '').localeCompare(a.lastDate ?? ''),
  }
  return rows?.toSorted(compare[order])
}

/** What a batch did, one line; `null` while it only waits. */
export function batchOutcome(
  batch: Pick<Batch, 'status' | 'trashed' | 'failed' | 'unsubscribeStatus' | 'error'>,
): string | null {
  if (batch.status === 'proposed') return null
  if (batch.status === 'running') return 'Running. A large batch can take a few minutes.'
  if (batch.status === 'dismissed') return 'Dismissed.'
  return [
    `${batch.trashed} moved to Trash`,
    ...(batch.failed > 0 ? [`${batch.failed} the provider refused`] : []),
    ...(batch.unsubscribeStatus ? [`unsubscribe: ${batch.unsubscribeStatus}`] : []),
    ...(batch.error ? [batch.error] : []),
  ].join(', ')
}
