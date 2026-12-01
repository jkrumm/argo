import { describe, expect, it } from 'bun:test'
import { MutationObserver, QueryClient } from '@tanstack/react-query'
import { calendarQueries } from '../../lib/queries/calendar'
import type { TaskItem } from './model'
import { removeTaskOptions } from './mutations'

const key = calendarQueries.ticktickProjectTasks('p1').queryKey
const task = (id: string): TaskItem => ({
  id,
  listId: 'p1',
  projectId: 'p1',
  projectName: 'Work',
  title: id,
  dueKey: null,
  dueAtMs: null,
  priority: 0,
})

function setup(send: () => Promise<unknown>) {
  const client = new QueryClient()
  client.setQueryData(key, { data: { tasks: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] } } as never)
  const failures: string[] = []
  const observer = new MutationObserver(
    client,
    removeTaskOptions(client, send, (action, failed) => failures.push(`${action} ${failed.id}`)),
  )
  const ids = () =>
    (client.getQueryData(key) as { data: { tasks: Array<{ id: string }> } }).data.tasks.map(
      (t) => t.id,
    )
  return { observer, ids, failures }
}

describe('completing a task optimistically', () => {
  it('takes it out of its list before TickTick answers', async () => {
    const answer = Promise.withResolvers<void>()
    const t = setup(() => answer.promise)
    const done = t.observer.mutate({ action: 'complete', task: task('b') })
    await Bun.sleep(1)
    expect(t.ids()).toEqual(['a', 'c'])
    answer.resolve()
    await done
    expect(t.ids()).toEqual(['a', 'c'])
    expect(t.failures).toEqual([])
  })

  it('puts it back where it was when TickTick refuses', async () => {
    const t = setup(async () => {
      throw new Error('refused')
    })
    await expect(t.observer.mutate({ action: 'complete', task: task('b') })).rejects.toThrow(
      'refused',
    )
    expect(t.ids()).toEqual(['a', 'b', 'c'])
    expect(t.failures).toEqual(['complete b'])
  })
})
