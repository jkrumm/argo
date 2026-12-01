import { useMutation, useQueryClient } from '@tanstack/react-query'
import { unwrap } from 'basalt-ui'
import { emit } from 'basalt-ui/commands'
import { api } from '../../lib/eden'
import type { TaskItem } from './model'
import { refreshAfterLastWrite, removeTaskOptions, WRITE_KEY, type TaskAction } from './optimistic'

async function send(action: TaskAction, task: TaskItem) {
  const route = api.ticktick.projects({ projectId: task.projectId }).tasks({ taskId: task.id })
  return unwrap(await (action === 'complete' ? route.complete.post() : route.delete()))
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
  return useMutation(removeTaskOptions(queryClient, send, notifyFailure))
}

export function useCreateTask() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationKey: WRITE_KEY,
    mutationFn: async (body: { title: string; dueDate?: string }) =>
      unwrap(await api.ticktick.tasks.post(body)),
    onError: (_error, body) =>
      emit('tasks:error', { message: body.title }, { title: 'Could not add the task' }),
    onSettled: () => refreshAfterLastWrite(queryClient),
  })
}
