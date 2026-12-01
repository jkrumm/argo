export type TaskList = { id: string; name: string; color?: string | null | undefined }

type RawProject = {
  id?: string | undefined
  name?: string | undefined
  color?: string | null | undefined
  closed?: boolean | null | undefined
  kind?: string | null | undefined
}

/** Every TickTick read sits under this key; one list's tasks under `taskListKey`. */
export const TASKS_KEY = ['calendar', 'ticktick'] as const

export const taskListKey = (listId: string) => [...TASKS_KEY, 'projects', listId, 'tasks'] as const

/** TickTick's project list leaves the inbox out; its data route takes this id. */
export const INBOX: TaskList = { id: 'inbox', name: 'Inbox' }

/** The lists that hold open tasks: the inbox first, then every project that is not archived or a note list. */
export function taskLists(response: { data: readonly RawProject[] }): { data: TaskList[] } {
  const projects = response.data.flatMap((p) =>
    p.id && p.closed !== true && p.kind !== 'NOTE'
      ? [{ id: p.id, name: p.name ?? p.id, color: p.color }]
      : [],
  )
  return { data: [INBOX, ...projects] }
}
