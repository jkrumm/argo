/* oxlint-disable typescript/no-explicit-any -- throwaway spike script over untyped JSON and route tables */
const [a, b] = await Promise.all(process.argv.slice(2, 4).map((p) => Bun.file(p).json()))
const stable = (v: any): string =>
  Array.isArray(v)
    ? '[' + v.map(stable).join(',') + ']'
    : v && typeof v === 'object'
      ? '{' +
        Object.keys(v)
          .sort()
          .map((k) => JSON.stringify(k) + ':' + stable(v[k]))
          .join(',') +
        '}'
      : JSON.stringify(v)
const paths = new Set([...Object.keys(a.paths), ...Object.keys(b.paths)])
const changed = [...paths].filter((p) => stable(a.paths[p]) !== stable(b.paths[p]))
const added = [...paths].filter((p) => !a.paths[p]),
  removed = [...paths].filter((p) => !b.paths[p])
console.log(
  'paths',
  Object.keys(a.paths).length,
  '->',
  Object.keys(b.paths).length,
  'changed',
  changed.length,
  'added',
  added.join(' ') || '-',
  'removed',
  removed.join(' ') || '-',
)
console.log(
  'non-paths equal',
  stable({ ...a, paths: 0 }) === stable({ ...b, paths: 0 }),
  'components',
  Object.keys(b.components?.schemas ?? {}).length,
)
if (process.argv[4]) console.log(changed.join('\n'))
