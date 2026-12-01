/* oxlint-disable typescript/no-explicit-any -- throwaway spike script over untyped JSON and route tables */
// usage: bun dump.ts <repoDir> <out.json>
const [repo, out] = process.argv.slice(2)
const { app } = await import(repo + '/apps/api/src/app.ts')
const res = await app.handle(new Request('http://localhost/openapi/json'))
if (res.status !== 200)
  throw new Error('spec ' + res.status + ' ' + (await res.text()).slice(0, 300))
const text = await res.text()
await Bun.write(out, text)
const spec = JSON.parse(text)
console.log(
  'bytes',
  new TextEncoder().encode(text).length,
  'paths',
  Object.keys(spec.paths).length,
  'ops',
  Object.values(spec.paths).reduce((n: number, p: any) => n + Object.keys(p).length, 0),
  'components',
  Object.keys(spec.components?.schemas ?? {}).length,
)
process.exit(0)
