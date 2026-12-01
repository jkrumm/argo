import { describe, expect, test } from 'bun:test'
import { FINANCE_DATA, isVaultData } from './client'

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
