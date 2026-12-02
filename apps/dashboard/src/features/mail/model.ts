import { format, isSameYear } from 'date-fns'

/** How many open topics ask for the owner; `more` when the core's digest hit its cap. */
export type NeedsMe = { count: number; more: boolean }

export const needsMeOf = (digest: { needsMeTopics: number; needsMeCapped: boolean }): NeedsMe => ({
  count: digest.needsMeTopics,
  more: digest.needsMeCapped,
})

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

/** `3 Nov`, with the year only when it is not this one; a dash for a missing or unreadable date. */
export function mailDay(iso: string | null, now: number): string {
  const date = new Date(iso ?? '')
  if (Number.isNaN(date.getTime())) return '—'
  return format(date, isSameYear(date, now) ? 'd MMM' : 'd MMM yyyy')
}

export function mailTime(iso: string | null, now: number): string {
  const date = new Date(iso ?? '')
  if (Number.isNaN(date.getTime())) return '—'
  return `${mailDay(iso, now)}, ${format(date, 'HH:mm')}`
}

/** Who wrote a message: the owner's own mail is "You → recipient". */
export function senderLabel(message: {
  direction: 'inbound' | 'outbound'
  from: string
  fromName: string | null
  to: readonly string[]
}): string {
  if (message.direction === 'inbound') return message.fromName || message.from || 'Unknown sender'
  const [first, ...rest] = message.to
  if (first === undefined) return 'You'
  return `You → ${first}${rest.length > 0 ? ` +${rest.length}` : ''}`
}

export type Tier = 'needs_me' | 'worth_reading' | 'records' | 'noise'

export const TIER_LABELS: Record<Tier, string> = {
  needs_me: 'needs you',
  worth_reading: 'worth reading',
  records: 'records',
  noise: 'noise',
}

/** The digest's tier counts as one fact, the tiers with mail only: `last 30 days: 35 need you, 76 records`. */
export function tierSummary(digest: {
  days: number
  counts: { needsMe: number; worthReading: number; records: number; noise: number }
}): string {
  const { counts } = digest
  const parts = (
    [
      [counts.needsMe, 'need you'],
      [counts.worthReading, 'worth reading'],
      [counts.records, 'records'],
      [counts.noise, 'noise'],
    ] as const
  )
    .filter(([n]) => n > 0)
    .map(([n, label]) => `${n} ${label}`)
  return parts.length === 0
    ? `no mail in the last ${digest.days} days`
    : `last ${digest.days} days: ${parts.join(', ')}`
}
