import { mutationOptions, useMutation, useQueryClient } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { unwrap } from 'basalt-ui'
import { emit } from 'basalt-ui/commands'
import { api } from '../../lib/eden'
import { calendarQueries } from '../../lib/queries/calendar'
import type { TaskItem } from './model'

export type TaskAction = 'complete' | 'delete'

const WRITE_KEY = ['ticktick', 'write'] as const
const TASKS_KEY = [...calendarQueries.all(), 'ticktick'] as const

type ListData = { data: { tasks: Array<{ id?: string | undefined }> } }

const listKey = (listId: string) => calendarQueries.ticktickProjectTasks(listId).queryKey

async function send(action: TaskAction, task: TaskItem) {
  const route = api.ticktick.projects({ projectId: task.projectId }).tasks({ taskId: task.id })
  return unwrap(await (action === 'complete' ? route.complete.post() : route.delete()))
}

/**
 * Complete or delete: the task leaves its list at once and comes back if TickTick refuses. Only
 * this task is put back, so a second write in flight keeps its own removal.
 */
export function removeTaskOptions(
  queryClient: QueryClient,
  sendAction: (action: TaskAction, task: TaskItem) => Promise<unknown> = send,
  onFailure: (action: TaskAction, task: TaskItem) => void = notifyFailure,
) {
  return mutationOptions({
    mutationKey: WRITE_KEY,
    mutationFn: ({ action, task }: { action: TaskAction; task: TaskItem }) =>
      sendAction(action, task),
    onMutate: async ({ task }) => {
      const queryKey = listKey(task.listId)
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
        queryClient.setQueryData(listKey(task.listId), ((current: ListData | undefined) => {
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
    // The last write to settle reads the lists again; an earlier one would bring back a task
    // whose own write is still in flight.
    onSettled: () => {
      if (queryClient.isMutating({ mutationKey: WRITE_KEY }) > 1) return
      return queryClient.invalidateQueries({ queryKey: TASKS_KEY })
    },
  })
}

function notifyFailure(action: TaskAction, task: TaskItem) {
  emit(
    'tasks:error',
    { message: task.title },
    { title: action === 'complete' ? 'Could not complete the task' : 'Could not delete the task' },
  )
}

export function useRemoveTask() {
  const queryClient = useQueryClient()
  return useMutation(removeTaskOptions(queryClient))
}

export function useCreateTask() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationKey: WRITE_KEY,
    mutationFn: async (body: { title: string; dueDate?: string }) =>
      unwrap(await api.ticktick.tasks.post(body)),
    onError: (_error, body) =>
      emit('tasks:error', { message: body.title }, { title: 'Could not add the task' }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: TASKS_KEY }),
  })
}
