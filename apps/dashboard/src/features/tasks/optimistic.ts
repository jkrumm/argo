// The cache side of a task write: no API client and no UI here, both are passed in.
import { mutationOptions } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { TASKS_KEY, taskListKey } from './lists'
import type { TaskItem } from './model'

export type TaskAction = 'complete' | 'delete'

export const WRITE_KEY = ['ticktick', 'write'] as const

type ListData = { data: { tasks: Array<{ id?: string | undefined }> } }

/**
 * The last write to settle reads the lists again; an earlier one would bring back a task whose own
 * write is still in flight.
 */
export function refreshAfterLastWrite(queryClient: QueryClient) {
  if (queryClient.isMutating({ mutationKey: WRITE_KEY }) > 1) return
  return queryClient.invalidateQueries({ queryKey: TASKS_KEY })
}

/**
 * Complete or delete: the task leaves its list at once and comes back if TickTick refuses. Only
 * this task is put back, so a second write in flight keeps its own removal.
 */
export function removeTaskOptions(
  queryClient: QueryClient,
  sendAction: (action: TaskAction, task: TaskItem) => Promise<unknown>,
  onFailure: (action: TaskAction, task: TaskItem) => void,
) {
  return mutationOptions({
    mutationKey: WRITE_KEY,
    mutationFn: ({ action, task }: { action: TaskAction; task: TaskItem }) =>
      sendAction(action, task),
    onMutate: async ({ task }) => {
      const queryKey = taskListKey(task.listId)
      await queryClient.cancelQueries({ queryKey })
      const cached = queryClient.getQueryData(queryKey) as ListData | undefined
      const index = cached?.data.tasks.findIndex((t) => t.id === task.id) ?? -1
      const removed = cached?.data.tasks[index]
      if (cached && removed) {
        queryClient.setQueryData(queryKey, {
          ...cached,
          data: { ...cached.data, tasks: cached.data.tasks.toSpliced(index, 1) },
        } as never)
      }
      return { removed, index }
    },
    onError: (_error, { action, task }, context) => {
      const removed = context?.removed
      if (removed) {
        queryClient.setQueryData(taskListKey(task.listId), ((current: ListData | undefined) => {
          if (!current || current.data.tasks.some((t) => t.id === task.id)) return current
          return {
            ...current,
            data: {
              ...current.data,
              tasks: current.data.tasks.toSpliced(context.index, 0, removed),
            },
          }
        }) as never)
      }
      onFailure(action, task)
    },
    onSettled: () => refreshAfterLastWrite(queryClient),
  })
}
