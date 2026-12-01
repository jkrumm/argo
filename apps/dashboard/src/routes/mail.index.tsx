import { createFileRoute } from '@tanstack/react-router'
import { TopicsPage } from '../features/mail/topics-page'
import { mailStore } from '../lib/window-stores'

export const Route = createFileRoute('/mail/')({
  validateSearch: mailStore.validateSearch,
  component: TopicsPage,
})
