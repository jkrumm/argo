/* oxlint-disable typescript/no-explicit-any -- throwaway spike script over untyped JSON and route tables */
// compare two probe result files, ignoring JSON key order
const [a, b] = await Promise.all(process.argv.slice(2).map((p) => Bun.file(p).json()))
const norm = (v: string) => {
  const [code, ...rest] = v.split(' ')
  const body = rest.join(' ')
  try {
    const o = JSON.parse(body)
    const s = (x: any): string =>
      Array.isArray(x)
        ? '[' + x.map(s) + ']'
        : x && typeof x === 'object'
          ? '{' +
            Object.keys(x)
              .sort()
              .map((k) => k + ':' + s(x[k])) +
            '}'
          : JSON.stringify(x)
    return code + ' ' + s(o)
  } catch {
    return code + ' ' + body
  }
}
const keys = Object.keys(a)
const diff = keys.filter((k) => norm(a[k]) !== norm(b[k]))
console.log(keys.length, 'cases,', diff.length, 'differ')
for (const k of diff)
  console.log(' ', k, '|', norm(a[k]).slice(0, 90), '->', norm(b[k]).slice(0, 90))
