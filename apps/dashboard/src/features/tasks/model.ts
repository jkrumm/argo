import { addDays, format } from 'date-fns'
import type { TaskList } from './lists'

export type TaskItem = {
  id: string
  /** The list the task was read from (`inbox` for the inbox): its cache key. */
  listId: string
  /** The project id TickTick's complete and delete take (the inbox's real one differs from `inbox`). */
  projectId: string
  projectName: string
  title: string
  /** The calendar day it is due, or null for an undated task. */
  dueKey: string | null
  /** The instant, only on a task due at a clock time. */
  dueAtMs: number | null
  /** TickTick: 0 none, 1 low, 3 medium, 5 high. */
  priority: number
}

type RawTask = {
  id?: string | undefined
  projectId?: string | undefined
  title?: string | undefined
  dueDate?: string | null | undefined
  dueAt?: string | undefined
  priority?: number | undefined
  status?: number | undefined
}

/** The open tasks of one list's data response. */
export function toTaskItems(data: unknown, list: TaskList): TaskItem[] {
  const tasks = (data as { data?: { tasks?: unknown } } | undefined)?.data?.tasks
  if (!Array.isArray(tasks)) return []
  return (tasks as RawTask[]).flatMap((task) => {
    if (!task.id || (task.status ?? 0) !== 0) return []
    const dueAt = task.dueAt ? Date.parse(task.dueAt) : Number.NaN
    return [
      {
        id: task.id,
        listId: list.id,
        projectId: task.projectId ?? list.id,
        projectName: list.name,
        title: task.title?.trim() || '(no title)',
        dueKey: task.dueDate && task.dueDate.length >= 10 ? task.dueDate.slice(0, 10) : null,
        dueAtMs: Number.isNaN(dueAt) ? null : dueAt,
        priority: task.priority ?? 0,
      },
    ]
  })
}

export type BucketKey = 'overdue' | 'today' | 'week' | 'later'

export const BUCKET_LABEL: Record<BucketKey, string> = {
  overdue: 'Overdue',
  today: 'Today',
  week: 'Next 7 days',
  later: 'Later',
}

const NEXT_DAYS = 7

export const dayKeyOf = (ms: number): string => format(ms, 'yyyy-MM-dd')

export function bucketOf(dueKey: string | null, now: number): BucketKey {
  if (dueKey === null) return 'later'
  const today = dayKeyOf(now)
  if (dueKey < today) return 'overdue'
  if (dueKey === today) return 'today'
  return dueKey <= dayKeyOf(addDays(now, NEXT_DAYS).getTime()) ? 'week' : 'later'
}

/** Earliest due first (undated last), then the higher priority, then the title. */
export function compareTasks(a: TaskItem, b: TaskItem): number {
  if (a.dueKey !== b.dueKey) {
    if (a.dueKey === null) return 1
    if (b.dueKey === null) return -1
    return a.dueKey < b.dueKey ? -1 : 1
  }
  return b.priority - a.priority || a.title.localeCompare(b.title)
}

export type ProjectGroup = { listId: string; name: string; tasks: TaskItem[] }
export type TaskBucket = { key: BucketKey; count: number; projects: ProjectGroup[] }

/** The four groups of the tasks page, each split by project in the lists' own order. */
export function groupTasks(
  tasks: readonly TaskItem[],
  lists: readonly TaskList[],
  now: number,
): TaskBucket[] {
  return (Object.keys(BUCKET_LABEL) as BucketKey[]).map((key) => {
    const inBucket = tasks.filter((task) => bucketOf(task.dueKey, now) === key)
    const projects = lists.flatMap((list) => {
      const own = inBucket.filter((task) => task.listId === list.id).toSorted(compareTasks)
      return own.length === 0 ? [] : [{ listId: list.id, name: list.name, tasks: own }]
    })
    return { key, count: inBucket.length, projects }
  })
}

const PRIORITY_LABEL: Record<number, string> = { 1: 'Low', 3: 'Medium', 5: 'High' }

export const priorityLabel = (priority: number): string | null => PRIORITY_LABEL[priority] ?? null

/** The page headline, counted from the four groups. */
export function tasksSentence(buckets: readonly TaskBucket[]): string {
  const count = (key: BucketKey) => buckets.find((b) => b.key === key)?.count ?? 0
  const open = buckets.reduce((sum, b) => sum + b.count, 0)
  if (open === 0) return 'No open tasks.'
  const overdue = count('overdue')
  const today = count('today')
  if (overdue === 0 && today === 0) return `Nothing due today, ${open} open.`
  return `${overdue} overdue, ${today} due today.`
}
