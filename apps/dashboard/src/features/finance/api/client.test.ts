import { describe, expect, test } from 'bun:test'
import { QueryClient } from '@tanstack/react-query'
import { dropVaultRows, FINANCE_DATA, isVaultData } from './client'

const key = (...rest: unknown[]) => ({ queryKey: [...FINANCE_DATA, ...rest] })

describe('isVaultData', () => {
  test.each([
    ['depot', 'watchlist'],
    ['depot', 'candles', { isin: 'x' }],
    ['depot', 'candles-tail', {}],
    ['depot', 'quote', 'a,b', 'XETR'],
    ['depot', 'lists'],
    ['depot', 'board', 1],
  ])('keeps the public market read %j', (...rest) => expect(isVaultData(key(...rest))).toBe(false))

  test.each([
    ['depot', 'positions'],
    ['depot', 'plans'],
    ['depot', 'trades', 'all'],
    ['depot', 'orders', 'all'],
    ['depot', 'drawings', 'x'],
    ['depot', 'stats', 'x'],
    ['transactions', 'page', {}],
    ['net-worth'],
    ['meta'],
    ['depot', 'a-key-nobody-listed'],
  ])('drops the vault row %j', (...rest) => expect(isVaultData(key(...rest))).toBe(true))
})

describe('dropVaultRows', () => {
  test('removes vault rows and keeps the public market answers and the summary', () => {
    const queryClient = new QueryClient()
    const keys = {
      positions: [...FINANCE_DATA, 'depot', 'positions'],
      transactions: [...FINANCE_DATA, 'transactions', 'page'],
      watchlist: [...FINANCE_DATA, 'depot', 'watchlist'],
      quote: [...FINANCE_DATA, 'depot', 'quote', 'a', 'XETR'],
      summary: ['finance', 'summary'],
    }
    for (const queryKey of Object.values(keys)) queryClient.setQueryData(queryKey, { rows: 1 })

    dropVaultRows(queryClient)

    expect(queryClient.getQueryData(keys.positions)).toBeUndefined()
    expect(queryClient.getQueryData(keys.transactions)).toBeUndefined()
    expect(queryClient.getQueryData(keys.watchlist)).toEqual({ rows: 1 })
    expect(queryClient.getQueryData(keys.quote)).toEqual({ rows: 1 })
    expect(queryClient.getQueryData(keys.summary)).toEqual({ rows: 1 })
  })
})
