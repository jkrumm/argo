/**
 * Parses the OTLP exporter header list (`k=v,k2=v2`, values percent-encoded); malformed pairs are skipped.
 * basalt-server's `parseOtlpHeaders` is on its master but in no release yet: when one ships it, this file goes.
 */
export function parseOtlpHeaders(raw: string): Array<[string, string]> {
  const pairs: Array<[string, string]> = []
  for (const part of raw.split(',')) {
    const separator = part.indexOf('=')
    if (separator < 1) continue
    const name = part.slice(0, separator).trim()
    const rawValue = part.slice(separator + 1).trim()
    let value = rawValue
    try {
      value = decodeURIComponent(rawValue)
    } catch {
      // not percent-encoded after all: use it as written
    }
    if (name !== '') pairs.push([name, value])
  }
  return pairs
}
