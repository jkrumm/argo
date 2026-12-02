import { Anchor, Box, Card, Group, Stack, Text } from '@mantine/core'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { EmptyState, PageSummary, Section } from 'basalt-ui'
import { HYPERDX_BLOCK_CLASS } from '../../lib/hyperdx-options'
import { mailQueries } from '../../lib/queries/mail'
import { useNow } from '../../lib/use-now'
import { RetryButton } from '../calendar/retry-button'
import { mailDay, mailTime, messageCountLabel, senderLabel, TIER_LABELS } from './model'
import classes from './mail.module.css'

const BackLink = () => (
  <Anchor size="sm" renderRoot={(props) => <Link {...props} to="/mail" />}>
    All topics
  </Anchor>
)

/** One topic: its messages oldest first, each with its triage tier and the core's one-line snippet. No bodies here. */
export function TopicPage({ id }: { id: string }) {
  const now = useNow()
  const query = useQuery(mailQueries.topic(id))

  if (query.data === undefined) {
    return query.isError ? (
      <EmptyState
        tier="page"
        title="This topic could not be read"
        description="It may be gone, or the mail core is unreachable."
        action={
          <Group>
            <RetryButton
              label="Retry the topic"
              loading={query.isFetching}
              onClick={() => void query.refetch()}
            />
            <BackLink />
          </Group>
        }
      />
    ) : (
      <PageSummary loading />
    )
  }
  const { topic, messages } = query.data

  return (
    <Box className={HYPERDX_BLOCK_CLASS}>
      <Stack gap="md">
        <BackLink />
        <PageSummary
          sentence={topic.title}
          facts={[
            topic.needsMe && 'needs you',
            topic.accounts.join(', '),
            `${mailDay(topic.firstAt, now)} – ${mailDay(topic.lastAt, now)}`,
            topic.state === 'closed' && 'closed',
          ]}
        />
        <Card>
          <Stack gap="xs">
            <Text size="sm">{topic.summary ?? 'Not summarized yet.'}</Text>
          </Stack>
        </Card>
        <Card>
          <Section
            title="Messages"
            subtitle={`${messageCountLabel(messages.length)}, oldest first`}
          >
            <div role="list">
              {messages.map((message) => (
                <div role="listitem" key={message.id} className={classes.item}>
                  <div className={classes.message}>
                    <div className={classes.head}>
                      <span className={classes.title}>{message.subject || '(no subject)'}</span>
                      <span className={classes.date}>{mailTime(message.date, now)}</span>
                    </div>
                    <div className={classes.meta}>
                      {senderLabel(message)}
                      {message.tier && ` · ${TIER_LABELS[message.tier]}`}
                    </div>
                    {message.snippet && <div className={classes.summary}>{message.snippet}</div>}
                  </div>
                </div>
              ))}
            </div>
          </Section>
        </Card>
      </Stack>
    </Box>
  )
}
