import { describe, expect, it } from 'bun:test'
import { INBOX, taskLists } from './lists'
import { groupTasks, tasksSentence, toTaskItems } from './model'

const NOW = new Date(2026, 11, 1, 12, 0).getTime()
const WORK = { id: 'p1', name: 'Work' }

const data = (tasks: object[]) => ({ data: { tasks } })

describe('taskLists', () => {
  it('puts the inbox first and drops archived and note lists', () => {
    const lists = taskLists({
      data: [
        { id: 'p1', name: 'Work', kind: 'TASK' },
        { id: 'p2', name: 'Old', closed: true },
        { id: 'p3', name: 'Notes', kind: 'NOTE' },
      ],
    })
    expect(lists.data.map((l) => l.id)).toEqual(['inbox', 'p1'])
  })
})

describe('toTaskItems', () => {
  it('keeps open tasks, with the real project id of an inbox task', () => {
    const items = toTaskItems(
      data([
        { id: 'a', projectId: 'inbox99', title: 'A', dueDate: '2026-12-01', status: 0 },
        { id: 'b', title: 'done', status: 2 },
      ]),
      INBOX,
    )
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ listId: 'inbox', projectId: 'inbox99', dueAtMs: null })
  })
})

describe('groupTasks', () => {
  const task = (id: string, dueDate?: string, priority = 0) => ({
    id,
    title: id,
    priority,
    status: 0,
    ...(dueDate ? { dueDate } : {}),
  })

  it('splits into overdue, today, next 7 days and later, grouped by project', () => {
    const tasks = [
      ...toTaskItems(
        data([
          task('late', '2026-11-30'),
          task('now', '2026-12-01'),
          task('week-end', '2026-12-08'),
          task('after', '2026-12-09'),
          task('undated'),
        ]),
        WORK,
      ),
      ...toTaskItems(data([task('urgent', '2026-12-01', 5)]), INBOX),
    ]
    const buckets = groupTasks(tasks, [INBOX, WORK], NOW)
    expect(
      buckets.map((b) => [b.key, b.projects.map((p) => [p.name, p.tasks.map((t) => t.id)])]),
    ).toEqual([
      ['overdue', [['Work', ['late']]]],
      [
        'today',
        [
          ['Inbox', ['urgent']],
          ['Work', ['now']],
        ],
      ],
      ['week', [['Work', ['week-end']]]],
      ['later', [['Work', ['after', 'undated']]]],
    ])
    expect(tasksSentence(buckets)).toBe('1 overdue, 2 due today.')
  })

  it('says so when nothing is open', () => {
    expect(tasksSentence(groupTasks([], [INBOX], NOW))).toBe('No open tasks.')
  })
})
