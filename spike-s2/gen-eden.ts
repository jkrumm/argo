/* oxlint-disable typescript/no-explicit-any -- throwaway spike script over untyped JSON and route tables */
// usage: bun gen-eden.ts <spec.json> <out.ts>  — one verdict per spec operation on the Eden client's inferred data type
const [specFile, out] = process.argv.slice(2)
const spec = await Bun.file(specFile).json()
const lines = [
  "import { api } from './lib/eden'",
  'type IsAny<T> = 0 extends 1 & T ? true : false',
  'type Bare<M> = M extends unknown ? ([keyof M] extends [never] ? ({} extends M ? true : false) : false) : never',
  "type Verdict<T> = IsAny<T> extends true ? 'any' : [NonNullable<T>] extends [never] ? 'never' : unknown extends T ? 'unknown' : true extends Bare<NonNullable<T>> ? 'widened' : 'typed'",
]
const ops: string[] = []
for (const [path, item] of Object.entries<any>(spec.paths))
  for (const method of Object.keys(item)) {
    let expr = 'api'
    for (const seg of path.split('/').filter(Boolean)) {
      const param = seg.match(/^\{([^}]+)\}(.*)$/)
      expr += param
        ? `({ ${JSON.stringify(param[1] + param[2])}: '1' } as never)`
        : `[${JSON.stringify(seg)}]`
    }
    const n = ops.length
    ops.push(method.toUpperCase() + ' ' + path)
    lines.push(
      `export async function r${n}() { const res = await ${expr}.${method}(undefined as never); const v: Verdict<typeof res.data> = null as unknown as 'probe'; return v }`,
    )
  }
await Bun.write(out, lines.join('\n') + '\n')
await Bun.write(out + '.ops.json', JSON.stringify(ops))
console.log(ops.length, 'operations')
