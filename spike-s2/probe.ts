/* oxlint-disable typescript/no-explicit-any -- throwaway spike script over untyped JSON and route tables */
// usage: bun probe.ts <repoDir> <out.json>  — validation behaviour of every skinfold-log schema, mounted on echo routes
const [repo, out] = process.argv.slice(2)
const { Elysia } = await import(Bun.resolveSync('elysia', repo + '/apps/api'))
const { skinfoldLogRoutes } = await import(repo + '/apps/api/src/routes/skinfold-log.ts')
const version2 = (
  await Bun.file(Bun.resolveSync('elysia/package.json', repo + '/apps/api')).json()
).version.startsWith('2')
const hooks = (method: string, path: string) => {
  const r: any = skinfoldLogRoutes.routes.find((x: any) => x.method === method && x.path === path)
  if (!r)
    throw new Error(
      'no route ' +
        method +
        ' ' +
        path +
        ' in ' +
        skinfoldLogRoutes.routes.map((x: any) => x.method + ' ' + x.path),
    )
  return r.hooks ?? r.hook ?? r
}
const list = hooks('GET', '/skinfold-log'),
  summary = hooks('GET', '/skinfold-log/summary'),
  series = hooks('GET', '/skinfold-log/series')
const post = hooks('POST', '/skinfold-log'),
  del = hooks('DELETE', '/skinfold-log/:id')
for (const [n, s] of Object.entries({
  q: list.query,
  s: summary.query,
  b: post.body,
  p: del.params,
  r: list.response,
}))
  if (!s) throw new Error('missing schema ' + n)
let reply: any
const app: any = new Elysia()
const add = (m: string, path: string, handler: any, hook: any) =>
  version2 ? app[m](path, hook, handler) : app[m](path, handler, hook)
add('get', '/list', ({ query }: any) => query, { query: list.query })
add('get', '/summary', ({ query }: any) => query, { query: summary.query })
add('get', '/series', ({ query }: any) => query, { query: series.query })
add('post', '/post', ({ body }: any) => body, { body: post.body })
add('delete', '/del/:id', ({ params }: any) => params, { params: del.params })
add('get', '/r/list', () => reply, { response: list.response })
add('get', '/r/summary', () => reply, { response: summary.response })
add('get', '/r/series', () => reply, { response: series.response })
add(
  'post',
  '/r/post',
  ({ set }: any) => {
    set.status = 201
    return reply
  },
  { response: post.response },
)
add('delete', '/r/del', () => reply, { response: del.response })
const results: Record<string, string> = {}
const hit = async (key: string, url: string, init?: RequestInit) => {
  const res = await app.handle(new Request('http://localhost' + url, init))
  const text = await res.text()
  results[key] = res.status + ' ' + (res.status === 422 ? '' : text.slice(0, 300))
}
for (const q of [
  '',
  'page=2&limit=10',
  'page=0',
  'page=-1',
  'page=1.5',
  'page=abc',
  'page=',
  'page=%205%20',
  'page=0x10',
  'page=1e1',
  'page=Infinity',
  'page=007',
  'limit=200',
  'limit=201',
  'limit=0',
  'sort=site',
  'sort=bad',
  'order=asc',
  'order=up',
  'extra=1',
  'page=1&page=2',
  'page=9007199254740993',
  'sort=site&sort=date',
  'window=7d',
])
  await hit('list?' + q, '/list?' + q)
for (const route of ['summary', 'series'])
  for (const q of [
    '',
    'window=7d',
    'window=all',
    'window=1y',
    'from=2025-03-01',
    'from=2025-02-31',
    'from=2024-02-29',
    'from=2025-3-1',
    'from=',
    'to=2025-13-01',
    'to=2025-03-31',
    'from=2025-03-01T00:00:00Z',
    'extra=1',
  ])
    await hit(route + '?' + q, '/' + route + '?' + q)
for (const id of ['1', '0', '-1', '1.5', 'abc', '%2007', '007', '0x10', '1e2', 'Infinity'])
  await hit('id=' + id, '/del/' + id, { method: 'DELETE' })
const r = { site: 'abdominal', value_mm: 20 }
const bodies: Record<string, unknown> = {
  ok: { date: '2025-04-01', readings: [r] },
  empty: { date: '2025-04-01', readings: [] },
  badSite: { date: '2025-04-01', readings: [{ site: 'thigh', value_mm: 2 }] },
  low: { date: '2025-04-01', readings: [{ ...r, value_mm: 0.5 }] },
  high: { date: '2025-04-01', readings: [{ ...r, value_mm: 101 }] },
  stringNumber: { date: '2025-04-01', readings: [{ ...r, value_mm: '20' }] },
  badDate: { date: '2025-4-1', readings: [r] },
  unrealDate: { date: '2025-02-31', readings: [r] },
  noDate: { readings: [r] },
  extraKey: { date: '2025-04-01', readings: [r], extra: 1 },
  extraNested: { date: '2025-04-01', readings: [{ ...r, extra: 1 }] },
  nullReadings: { date: '2025-04-01', readings: null },
  notObject: 'x',
}
for (const [k, b] of Object.entries(bodies))
  await hit('body:' + k, '/post', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(b),
  })
const row = { id: 1, date: '2025-03-01', site: 'abdominal', value_mm: 20, created_at: null }
const sum = {
  current: null,
  ma7: 1,
  ma30: 1,
  trend: 'flat',
  weeklyDelta: null,
  monthlyDelta: null,
  mmPerWeek: null,
  direction: 'stable',
  perSite: [{ site: 'abdominal', current: null }],
}
const replies: [string, string, unknown, string?][] = [
  ['r:list ok', '/r/list', { data: [row], total: 1 }],
  ['r:list extra', '/r/list', { data: [{ ...row, extra: 1 }], total: 1, extra: 2 }],
  ['r:list floatTotal', '/r/list', { data: [row], total: 1.5 }],
  ['r:list missing', '/r/list', { data: [{ id: 1 }], total: 1 }],
  ['r:list stringTotal', '/r/list', { data: [row], total: '1' }],
  ['r:list stringId', '/r/list', { data: [{ ...row, id: '1' }], total: 1 }],
  ['r:summary ok', '/r/summary', sum],
  ['r:summary badTrend', '/r/summary', { ...sum, trend: 'x' }],
  ['r:summary extra', '/r/summary', { ...sum, extra: 1 }],
  [
    'r:series ok',
    '/r/series',
    { points: [{ date: 'd', average: 1, readings: [{ site: 'abdominal', valueMm: 1 }] }] },
  ],
  [
    'r:series badSite',
    '/r/series',
    { points: [{ date: 'd', average: 1, readings: [{ site: 'x', valueMm: 1 }] }] },
  ],
  ['r:post ok', '/r/post', { date: 'd', upserted: 1 }, 'POST'],
  ['r:del ok', '/r/del', { id: 1 }, 'DELETE'],
  ['r:del string404', '/r/del', 'Not found', 'DELETE'],
]
for (const [key, url, value, method] of replies) {
  reply = value
  await hit(key, url, { method: method ?? 'GET' })
}
await Bun.write(out, JSON.stringify(results, null, 1))
console.log(Object.keys(results).length, 'cases')
process.exit(0)
