import { beforeAll, describe, expect, it } from 'bun:test'
import { createApp } from '../app.js'
import { FAKE_API_SECRET, fakeDeps } from '../ports/fakes.js'

// Hardcoded on purpose, not read from gone.ts: dropping an entry from the table must fail here.
const GONE = [
  'GET /activities/summary',
  'GET /atlassian/confluence/spaces',
  'GET /atlassian/confluence/search',
  'GET /atlassian/confluence/pages/:id',
  'GET /atlassian/confluence/pages/:id/children',
  'GET /atlassian/confluence/recently-updated',
  'GET /daily-metrics',
  'GET /docker/homelab/containers',
  'GET /docker/homelab/stats',
  'GET /docker/homelab/logs/:name',
  'GET /docker/homelab/summary',
  'GET /docker/vps/containers',
  'GET /docker/vps/stats',
  'GET /docker/vps/logs/:name',
  'GET /docker/vps/summary',
  'GET /gitlab/me',
  'GET /gitlab/users/search',
  'GET /gitlab/users/by-username/:username',
  'GET /gitlab/merge-requests',
  'GET /gitlab/events/recent',
  'GET /gitlab/projects/:projectId/commits',
  'GET /gitlab/projects/:projectId/releases',
  'GET /gitlab/projects/:projectId/merge-requests/:iid',
  'GET /gitlab/projects/:projectId/merge-requests/:iid/approvals',
  'GET /gitlab/projects/:projectId/merge-requests/:iid/discussions',
  'GET /gmail/emails',
  'GET /gmail/emails/:id',
  'GET /atlassian/jira/me',
  'GET /atlassian/jira/my-issues',
  'GET /atlassian/jira/issue/:key',
  'GET /atlassian/jira/current-sprint',
  'GET /atlassian/jira/sprints',
  'GET /atlassian/jira/sprints/:sprintId',
  'GET /atlassian/jira/backlog',
  'GET /atlassian/jira/search',
  'GET /atlassian/jira/users/search',
  'GET /atlassian/jira/create-meta',
  'GET /atlassian/jira/issues/:key/transitions',
  'POST /atlassian/jira/issues',
  'PATCH /atlassian/jira/issues/:key',
  'POST /atlassian/jira/issues/:key/comments',
  'GET /m365/tools',
  'GET /m365/team',
  'POST /reading/stats',
  'POST /reading/reconcile',
  'POST /reading/want-to-read',
  'GET /summary',
  'GET /uptime-kuma/status',
  'GET /usage/movers',
  'GET /usage/insights',
  'GET /usage/headline',
  'GET /usage/breakdown',
  'GET /weather/forecast',
  'GET /weight-log',
  'DELETE /weight-log/:id',
  'GET /workouts/:id',
]

// Removed outright: no route left, so the 404 is Elysia's own.
const REMOVED = [
  'GET /marine/window',
  'GET /marine/spots',
  'GET /workout-sets',
  'POST /workout-sets',
  'PATCH /workout-sets/:id',
  'DELETE /workout-sets/:id',
  'POST /query',
]

// Live neighbours of the cut routes: each stays in the spec and behind the bearer.
const KEPT = [
  'GET /workouts/summary/strength',
  'GET /weight-log/summary',
  'POST /weight-log',
  'GET /daily-metrics/series',
  'GET /usage/summary',
  'POST /ticktick/tasks',
  'POST /ticktick/tasks/:taskId',
  'POST /ticktick/projects/:projectId/tasks/:taskId/complete',
  'GET /uptime-kuma/monitors',
  'GET /m365/important',
]

const split = (entry: string) => {
  const [method = '', path = ''] = entry.split(' ')
  return { method, path }
}
const sample = (path: string) => path.replace(/:\w+/g, 'sample')
const specKey = (path: string) => path.replace(/:(\w+)/g, '{$1}')
const bearer = { Authorization: `Bearer ${FAKE_API_SECRET}` }
const app = createApp(fakeDeps())

type Spec = { paths: Record<string, Record<string, unknown>> }
let spec: Spec

beforeAll(async () => {
  const res = await app.handle(new Request('http://localhost/openapi/json'))
  spec = (await res.json()) as Spec
})

const operationOf = (entry: string) => {
  const { method, path } = split(entry)
  return spec.paths[specKey(path)]?.[method.toLowerCase()]
}

describe('gone routes', () => {
  it('hardcodes the 56 routes removed from the API', () => {
    expect(GONE).toHaveLength(56)
    expect(REMOVED).toHaveLength(7)
  })

  it.each(GONE)('%s answers 410 Gone with a bearer', async (entry) => {
    const { method, path } = split(entry)
    const res = await app.handle(
      new Request(`http://localhost${sample(path)}`, { method, headers: bearer }),
    )
    expect(res.status).toBe(410)
    expect(await res.json()).toEqual({
      error: 'Gone',
      message: `${method} ${path} was removed from Argo`,
      removedOn: '2026-12-01',
      docs: 'https://argo.jkrumm.com/api/openapi/json',
      discovery: 'https://argo.jkrumm.com/api/',
    })
  })

  it.each(GONE)('%s answers 401 without a bearer', async (entry) => {
    const { method, path } = split(entry)
    const res = await app.handle(new Request(`http://localhost${sample(path)}`, { method }))
    expect(res.status).toBe(401)
  })

  it.each(REMOVED)('%s answers 404 with a bearer', async (entry) => {
    const { method, path } = split(entry)
    const res = await app.handle(
      new Request(`http://localhost${sample(path)}`, { method, headers: bearer }),
    )
    expect(res.status).toBe(404)
  })

  it.each([...GONE, ...REMOVED])('%s is not an operation in the OpenAPI spec', (entry) => {
    expect(operationOf(entry)).toBeUndefined()
  })
})

describe('routes kept beside the cut ones', () => {
  it.each(KEPT)('%s still answers 401 without a bearer', async (entry) => {
    const { method, path } = split(entry)
    const res = await app.handle(new Request(`http://localhost${sample(path)}`, { method }))
    expect(res.status).toBe(401)
  })

  it.each(KEPT)('%s is still an operation in the OpenAPI spec', (entry) => {
    expect(operationOf(entry)).toBeDefined()
  })
})
