/* oxlint-disable typescript/no-explicit-any -- throwaway spike script over untyped JSON and route tables */
// usage: bun eden-count.ts <tsc.log> <ops.json> <generated.ts>
const [log, opsFile, gen] = process.argv.slice(2)
const text = await Bun.file(log).text(),
  ops: string[] = await Bun.file(opsFile).json(),
  src = (await Bun.file(gen).text()).split('\n')
const verdicts = new Map<number, string>(),
  other: string[] = []
for (const line of text.split('\n')) {
  const m = line.match(/__spike_eden\.ts\((\d+),\d+\): error (TS\d+): (.*)/)
  if (!m) {
    if (/error TS/.test(line)) other.push(line)
    continue
  }
  const n = Number(src[Number(m[1]) - 1]?.match(/function r(\d+)/)?.[1])
  const v = m[3]!.match(
    /Type '"probe"' is not assignable to type '"?(any|never|unknown|widened|typed)"?'/,
  )?.[1]
  if (v) verdicts.set(n, v)
  else verdicts.set(n, 'error: ' + m[2] + ' ' + m[3]!.slice(0, 120))
}
const by: Record<string, string[]> = {}
ops.forEach((op, i) => {
  const v = verdicts.get(i) ?? 'no-diagnostic'
  ;(by[v] ??= []).push(op)
})
for (const [v, list] of Object.entries(by)) {
  console.log(v, list.length)
  if (v !== 'typed') console.log('   ' + list.join('\n   '))
}
console.log('total', ops.length, 'other tsc errors', other.length)
console.log(other.slice(0, 15).join('\n'))
