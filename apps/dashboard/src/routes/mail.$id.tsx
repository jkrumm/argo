import { createFileRoute } from '@tanstack/react-router'
import { TopicPage } from '../features/mail/topic-page'

export const Route = createFileRoute('/mail/$id')({ component: MailTopicRoute })

function MailTopicRoute() {
  const { id } = Route.useParams()
  return <TopicPage key={id} id={id} />
}
