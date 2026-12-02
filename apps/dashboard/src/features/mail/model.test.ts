import { describe, expect, it } from 'bun:test'
import {
  mailDay,
  mailFact,
  mailTime,
  needsMeOf,
  needsMeSentence,
  needsMeValue,
  senderLabel,
  tierSummary,
} from './model'

const NOW = new Date(2026, 11, 1, 12, 0).getTime()

describe('needs-you count', () => {
  it('counts the digest and says when the core capped it', () => {
    expect(needsMeValue(needsMeOf({ needsMeTopics: 2, needsMeCapped: false }))).toBe('2')
    expect(needsMeValue(needsMeOf({ needsMeTopics: 20, needsMeCapped: true }))).toBe('20+')
  })

  it('states it as a sentence', () => {
    expect(needsMeSentence({ count: 0, more: false })).toBe('No topic needs you.')
    expect(needsMeSentence({ count: 1, more: false })).toBe('1 topic needs you.')
    expect(needsMeSentence({ count: 20, more: true })).toBe('20+ topics need you.')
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

  it('shows a dash for a missing or unreadable date', () => {
    expect(mailDay('nonsense', NOW)).toBe('—')
    expect(mailDay(null, NOW)).toBe('—')
  })
})

describe('senderLabel', () => {
  const to = ['a@example.com', 'b@example.com']
  it('names the sender of received mail and the recipient of sent mail', () => {
    expect(senderLabel({ direction: 'inbound', from: 'x@example.com', fromName: null, to })).toBe(
      'x@example.com',
    )
    expect(
      senderLabel({ direction: 'inbound', from: 'x@example.com', fromName: 'The Bank', to }),
    ).toBe('The Bank')
    expect(senderLabel({ direction: 'outbound', from: 'me@example.com', fromName: null, to })).toBe(
      'You → a@example.com +1',
    )
    expect(
      senderLabel({ direction: 'outbound', from: 'me@example.com', fromName: null, to: [] }),
    ).toBe('You')
  })
})

describe('tierSummary', () => {
  it('lists the tiers that have mail', () => {
    const counts = { needsMe: 35, worthReading: 0, records: 76, noise: 340 }
    expect(tierSummary({ days: 30, counts })).toBe(
      'last 30 days: 35 need you, 76 records, 340 noise',
    )
  })

  it('says so when there is no mail', () => {
    const counts = { needsMe: 0, worthReading: 0, records: 0, noise: 0 }
    expect(tierSummary({ days: 30, counts })).toBe('no mail in the last 30 days')
  })
})
