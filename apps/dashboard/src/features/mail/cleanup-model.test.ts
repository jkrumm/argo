import { describe, expect, it } from 'bun:test'
import { cleanupFailure } from '../../lib/queries/mail-cleanup-error'
import { accountOptions, batchOutcome, ofAccount, proposalSentence, ranked } from './cleanup-model'

const done = { status: 'executed', trashed: 0, failed: 0, unsubscribeStatus: null, error: null }

describe('cleanup words', () => {
  it('counts the open proposals', () => {
    expect(proposalSentence(0)).toBe('No batch waits for your approval.')
    expect(proposalSentence(1)).toBe('1 batch waits for your approval.')
    expect(proposalSentence(4)).toBe('4 batches wait for your approval.')
  })

  it('states what a batch did, with each group’s count', () => {
    expect(batchOutcome({ ...done, status: 'proposed' })).toBeNull()
    expect(
      batchOutcome({
        status: 'executed',
        trashed: 40,
        failed: 2,
        unsubscribeStatus: 'sent',
        error: null,
      }),
    ).toBe('40 moved to Trash, 2 the provider refused, unsubscribe: sent')
  })

  it('ranks the rows of every account together', () => {
    const rows = [
      { messages: 5, bytes: 90, lastDate: '2026-11-01T00:00:00Z' },
      { messages: 981, bytes: 10, lastDate: null },
      { messages: 40, bytes: 50, lastDate: '2026-12-01T00:00:00Z' },
    ]
    expect(ranked(rows, 'count')?.map((r) => r.messages)).toEqual([981, 40, 5])
    expect(ranked(rows, 'size')?.map((r) => r.messages)).toEqual([5, 40, 981])
    expect(ranked(rows, 'last')?.map((r) => r.messages)).toEqual([40, 5, 981])
    expect(ranked(undefined, 'count')).toBeUndefined()
  })

  it('keeps the chosen account selectable and filters by it', () => {
    const rows = [{ account: 'b@example.com' }, { account: 'a@example.com' }]
    expect(accountOptions(rows, 'c@example.com').map((o) => o.value)).toEqual([
      '',
      'a@example.com',
      'b@example.com',
      'c@example.com',
    ])
    expect(ofAccount(rows, '')).toHaveLength(2)
    expect(ofAccount(rows, 'a@example.com')).toEqual([{ account: 'a@example.com' }])
    expect(ofAccount(undefined, 'a@example.com')).toBeUndefined()
  })

  it('reads a refused call: the 401 keeps its status, a core problem its detail', () => {
    expect(cleanupFailure(401, null).status).toBe(401)
    expect(cleanupFailure(403, { error: 'owner_key_required' }).message).toBe(
      'The owner key was refused.',
    )
    expect(cleanupFailure(409, { detail: 'The owner chose to keep this sender.' }).message).toBe(
      'The owner chose to keep this sender.',
    )
  })
})
