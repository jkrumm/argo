import { describe, expect, it } from 'bun:test'
import type { ticktickOps } from '../clients/ticktick.js'
import { createTicktickRoutes } from './ticktick.js'

type Ops = typeof ticktickOps

const sdk = (status: number, body: { data?: unknown; error?: unknown }) =>
  ({ ...body, response: new Response(null, { status }) }) as never

function setup(overrides: Partial<Ops> = {}) {
  const calls: unknown[][] = []
  const record =
    <T>(name: string, answer: T) =>
    async (...args: unknown[]) => {
      calls.push([name, ...args])
      return answer
    }
  const ops: Ops = {
    getProjects: record('getProjects', sdk(200, { data: [] })) as Ops['getProjects'],
    getProjectData: record('getProjectData', sdk(200, { data: { tasks: [] } })) as never,
    createTask: record('createTask', sdk(200, { data: { id: 't1' } })) as never,
    updateTask: record('updateTask', Response.json({ id: 't1' })) as Ops['updateTask'],
    completeTask: record('completeTask', sdk(200, { data: {} })) as never,
    deleteTask: record('deleteTask', sdk(200, { data: {} })) as never,
    ...overrides,
  }
  const app = createTicktickRoutes({ ops })
  const send = (method: string, path: string, body?: unknown) =>
    app.handle(
      new Request(`http://localhost/ticktick${path}`, {
        method,
        ...(body === undefined
          ? {}
          : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      }),
    )
  return { calls, send }
}

describe('POST /ticktick/tasks/:taskId', () => {
  it('sends the change upstream with the date as a UTC all-day task', async () => {
    const t = setup({
      updateTask: async (taskId, body) => {
        expect(taskId).toBe('t1')
        expect(body).toMatchObject({
          priority: 3,
          dueDate: '2026-12-02T00:00:00+0000',
          isAllDay: true,
          timeZone: 'UTC',
        })
        return Response.json({ id: 't1', dueDate: '2026-12-02T00:00:00.000+0000', priority: 3 })
      },
    })
    const res = await t.send('POST', '/tasks/t1', { priority: 3, dueDate: '2026-12-02' })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ id: 't1', dueDate: '2026-12-02', priority: 3 })
  })

  it('answers the upstream status and body when TickTick refuses', async () => {
    const t = setup({ updateTask: async () => new Response('no such task', { status: 404 }) })
    const res = await t.send('POST', '/tasks/t1', { title: 'x' })
    expect(res.status).toBe(404)
    expect(await res.text()).toBe('no such task')
  })
})

describe('POST /ticktick/projects/:projectId/tasks/:taskId/complete', () => {
  it('completes the task', async () => {
    const t = setup()
    const res = await t.send('POST', '/projects/p1/tasks/t1/complete')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ data: {} })
    expect(t.calls).toEqual([['completeTask', 'p1', 't1']])
  })

  it('never answers 200 for a failed completion', async () => {
    const t = setup({ completeTask: (async () => sdk(500, { error: { code: 'x' } })) as never })
    const res = await t.send('POST', '/projects/p1/tasks/t1/complete')
    expect(res.status).toBe(500)
  })

  it("maps TickTick's own 401 to 502, so a caller does not read it as its bearer", async () => {
    const t = setup({ completeTask: (async () => sdk(401, { error: 'bad key' })) as never })
    const res = await t.send('POST', '/projects/p1/tasks/t1/complete')
    expect(res.status).toBe(502)
  })
})

describe('create and delete failures', () => {
  it('answers the upstream status instead of an empty success', async () => {
    const failing = (async () => sdk(429, { error: 'slow down' })) as never
    const t = setup({ createTask: failing, deleteTask: failing })
    expect((await t.send('POST', '/tasks', { title: 'x' })).status).toBe(429)
    expect((await t.send('DELETE', '/projects/p1/tasks/t1')).status).toBe(429)
  })
})

describe('the documented 502', () => {
  it('carries TickTick’s own text through all four write routes', async () => {
    const refused = (async () => sdk(403, { error: 'forbidden key' })) as never
    const t = setup({
      createTask: refused,
      completeTask: refused,
      deleteTask: refused,
      updateTask: async () => new Response('forbidden key', { status: 403 }),
    })
    for (const [method, path, body] of [
      ['POST', '/tasks', { title: 'x' }],
      ['POST', '/tasks/t1', { title: 'x' }],
      ['POST', '/projects/p1/tasks/t1/complete', undefined],
      ['DELETE', '/projects/p1/tasks/t1', undefined],
    ] as const) {
      const res = await t.send(method, path, body)
      expect(res.status).toBe(502)
      expect(await res.text()).toBe('forbidden key')
    }
  })
})

describe('task dates', () => {
  it('reads the calendar day in the task’s own zone and keeps a due time', async () => {
    const tasks = [
      {
        id: 'allday',
        isAllDay: true,
        timeZone: 'Europe/Berlin',
        dueDate: '2026-11-30T23:00:00.000+0000',
      },
      {
        id: 'timed',
        isAllDay: false,
        timeZone: 'Europe/Berlin',
        dueDate: '2026-12-01T08:30:00.000+0000',
      },
      { id: 'zoneless', dueDate: '2026-12-01T00:00:00.000+0000' },
      { id: 'bad-zone', timeZone: 'Mars/Olympus', dueDate: '2026-12-01T00:00:00.000+0000' },
    ]
    const t = setup({
      getProjectData: (async () => sdk(200, { data: { tasks } })) as never,
    })
    const res = await t.send('GET', '/projects/inbox/data')
    const body = (await res.json()) as {
      data: { tasks: Array<{ id: string; dueDate: string; dueAt?: string }> }
    }
    expect(body.data.tasks.map((task) => [task.id, task.dueDate, task.dueAt])).toEqual([
      ['allday', '2026-12-01', undefined],
      ['timed', '2026-12-01', '2026-12-01T08:30:00.000Z'],
      ['zoneless', '2026-12-01', undefined],
      ['bad-zone', '2026-12-01', undefined],
    ])
  })
})
