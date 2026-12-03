import { describe, expect, it } from 'bun:test'
import { parseOtlpHeaders } from './otlp-headers.js'

// The ingestion key reaches the exporters through these headers (index.ts) and the dashboard's OTLP relay.
describe('parseOtlpHeaders', () => {
  it('reads name=value pairs', () => {
    expect(parseOtlpHeaders('authorization=key, x-team=argo')).toEqual([
      ['authorization', 'key'],
      ['x-team', 'argo'],
    ])
  })

  it('percent-decodes a value and splits at the first =', () => {
    expect(parseOtlpHeaders('authorization=Bearer%20a=b')).toEqual([
      ['authorization', 'Bearer a=b'],
    ])
  })

  it('uses a value that is not percent-encoded as written', () => {
    expect(parseOtlpHeaders('authorization=100%')).toEqual([['authorization', '100%']])
  })

  it('skips an entry with no name or no =', () => {
    expect(parseOtlpHeaders(',=x,novalue,a=b')).toEqual([['a', 'b']])
  })

  it('is empty for an empty list', () => {
    expect(parseOtlpHeaders('')).toEqual([])
  })
})
