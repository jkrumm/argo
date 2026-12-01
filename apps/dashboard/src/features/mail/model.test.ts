import { describe, expect, it } from 'bun:test'
import {
  mailDay,
  mailFact,
  mailTime,
  needsMeOf,
  needsMeSentence,
  needsMeValue,
  senderLabel,
} from './model'

const NOW = new Date(2026, 11, 1, 12, 0).getTime()

describe('needs-you count', () => {
  it('counts one page and says when there are more', () => {
    expect(needsMeValue(needsMeOf({ rows: [1, 2], nextCursor: null }))).toBe('2')
    expect(needsMeValue(needsMeOf({ rows: [1, 2], nextCursor: 'x' }))).toBe('2+')
  })

  it('states it as a sentence', () => {
    expect(needsMeSentence({ count: 0, more: false })).toBe('No topic needs you.')
    expect(needsMeSentence({ count: 1, more: false })).toBe('1 topic needs you.')
    expect(needsMeSentence({ count: 100, more: true })).toBe('100+ topics need you.')
  })
})

describe('Today’s mail line', () => {
  it('counts the topics that need the owner, and says when it cannot', () => {
    expect(mailFact({ count: 0, more: false })).toBe('no mail topic needs you')
    expect(mailFact({ count: 1, more: false })).toBe('1 mail topic needs you')
    expect(mailFact({ count: 5, more: false })).toBe('5 mail topics need you')
    expect(mailFact(null)).toBe('mail unavailable')
  })
})

describe('mail dates', () => {
  it('adds the year only for another year', () => {
    expect(mailDay(new Date(2026, 10, 3, 9, 5).toISOString(), NOW)).toBe('3 Nov')
    expect(mailDay(new Date(2025, 10, 3, 9, 5).toISOString(), NOW)).toBe('3 Nov 2025')
    expect(mailTime(new Date(2026, 10, 3, 9, 5).toISOString(), NOW)).toBe('3 Nov, 09:05')
  })

  it('shows a dash for an unreadable date', () => {
    expect(mailDay('nonsense', NOW)).toBe('—')
  })
})

describe('senderLabel', () => {
  const to = ['a@example.com', 'b@example.com']
  it('names the sender of received mail and the recipient of sent mail', () => {
    expect(
      senderLabel({ direction: 'inbound', fromAddress: 'x@example.com', toAddresses: to }),
    ).toBe('x@example.com')
    expect(senderLabel({ direction: 'outbound', fromAddress: null, toAddresses: to })).toBe(
      'You → a@example.com +1',
    )
    expect(senderLabel({ direction: 'outbound', fromAddress: null, toAddresses: [] })).toBe('You')
  })
})
