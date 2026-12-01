import { format, isSameYear } from 'date-fns'

/** How many open topics ask for the owner; `more` when one read could not hold them all. */
export type NeedsMe = { count: number; more: boolean }

export const needsMeOf = (list: {
  rows: readonly unknown[]
  nextCursor: string | null
}): NeedsMe => ({ count: list.rows.length, more: list.nextCursor !== null })

export const needsMeValue = ({ count, more }: NeedsMe) => `${count}${more ? '+' : ''}`

export function needsMeSentence(needs: NeedsMe): string {
  if (needs.count === 0) return 'No topic needs you.'
  return needs.count === 1 && !needs.more
    ? '1 topic needs you.'
    : `${needsMeValue(needs)} topics need you.`
}

/** Today's line about mail; `null`: the count could not be read. */
export function mailFact(needs: NeedsMe | null): string {
  if (needs === null) return 'mail unavailable'
  if (needs.count === 0) return 'no mail topic needs you'
  return needs.count === 1 && !needs.more
    ? '1 mail topic needs you'
    : `${needsMeValue(needs)} mail topics need you`
}

export const messageCountLabel = (n: number) => (n === 1 ? '1 message' : `${n} messages`)

/** `3 Nov`, with the year only when it is not this one. */
export function mailDay(iso: string, now: number): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return format(date, isSameYear(date, now) ? 'd MMM' : 'd MMM yyyy')
}

export function mailTime(iso: string, now: number): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return `${mailDay(iso, now)}, ${format(date, 'HH:mm')}`
}

/** Who wrote a message: the owner's own mail is "You → recipient". */
export function senderLabel(message: {
  direction: 'inbound' | 'outbound'
  fromAddress: string | null
  toAddresses: readonly string[]
}): string {
  if (message.direction === 'inbound') return message.fromAddress ?? 'Unknown sender'
  const [first, ...rest] = message.toAddresses
  if (first === undefined) return 'You'
  return `You → ${first}${rest.length > 0 ? ` +${rest.length}` : ''}`
}
