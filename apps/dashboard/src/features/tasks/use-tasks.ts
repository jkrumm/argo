import { useQueries, useQuery } from '@tanstack/react-query'
import { calendarQueries } from '../../lib/queries/calendar'
import { shotState } from '../../lib/shot-state'
import { taskFeedState, taskReadFailed } from '../calendar/query-state'
import type { TaskList } from './lists'
import { toTaskItems, type TaskItem } from './model'

export type TaskFeedResult = {
  tasks: TaskItem[]
  lists: TaskList[]
  state: 'loading' | 'error' | 'ready'
  retry: () => void
  retrying: boolean
}

/** Every open task: the list of lists, then one read per list. */
export function useTasks(): TaskFeedResult {
  const listsQuery = useQuery(calendarQueries.ticktickProjects())
  // Under the shot's `empty` TickTick holds no list: the real "no tasks" branch.
  const lists = shotState() === 'empty' ? [] : (listsQuery.data?.data ?? [])
  const taskQueries = useQueries({
    queries: lists.map((list) => calendarQueries.ticktickProjectTasks(list.id)),
  })
  const reads = [listsQuery, ...taskQueries]
  const failed = reads.filter(taskReadFailed)
  return {
    tasks: lists.flatMap((list, i) => toTaskItems(taskQueries[i]?.data, list)),
    lists,
    state: shotState() === 'empty' ? 'ready' : taskFeedState(reads),
    retry: () => {
      for (const query of failed) void query.refetch()
    },
    retrying: failed.some((query) => query.isFetching),
  }
}
