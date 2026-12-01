import { describe, expect, test } from 'bun:test'
import { isMoneyText } from './amount-blur'

describe('isMoneyText', () => {
  test.each(['1.150 €', '€1,200', '+€1,200', '−€340', '12K €', '$42.10', '1.234,56 EUR', '▲ €340'])(
    'finds %s',
    (text) => expect(isMoneyText(text)).toBe(true),
  )

  test.each(['25 %', 'Net worth', '€', '12 units', 'Jun ’25', ''])('skips %s', (text) =>
    expect(isMoneyText(text)).toBe(false),
  )
})
