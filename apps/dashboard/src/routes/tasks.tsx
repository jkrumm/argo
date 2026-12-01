import { createFileRoute } from '@tanstack/react-router'
import { TasksPage } from '../features/tasks/tasks-page'
import { calendarQueries } from '../lib/queries/calendar'

export const Route = createFileRoute('/tasks')({
  loader: ({ context }) => {
    void context.queryClient.prefetchQuery(calendarQueries.ticktickProjects())
  },
  component: TasksPage,
})
