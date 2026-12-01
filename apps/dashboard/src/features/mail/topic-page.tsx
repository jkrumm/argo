import { Anchor, Box, Card, Group, Stack, Text } from '@mantine/core'
import { IconExternalLink } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { EmptyState, PageSummary, Section } from 'basalt-ui'
import { HYPERDX_BLOCK_CLASS } from '../../lib/hyperdx-options'
import { mailQueries } from '../../lib/queries/mail'
import { isSafeHttpUrl } from '../../lib/safe-url'
import { useNow } from '../../lib/use-now'
import { RetryButton } from '../calendar/retry-button'
import { mailDay, mailTime, messageCountLabel, senderLabel } from './model'
import classes from './mail.module.css'

const BackLink = () => (
  <Anchor size="sm" renderRoot={(props) => <Link {...props} to="/mail" />}>
    All topics
  </Anchor>
)

function OriginalLink({ href, label }: { href: string; label: string }) {
  if (!isSafeHttpUrl(href)) return null
  return (
    <Anchor href={href} target="_blank" rel="noopener noreferrer" size="xs">
      <Group gap={4} component="span" wrap="nowrap">
        {label}
        <IconExternalLink size={12} aria-hidden />
      </Group>
    </Anchor>
  )
}

/** One topic: its messages oldest first, each with the gateway's one-line summary. No bodies here. */
export function TopicPage({ id }: { id: string }) {
  const now = useNow()
  const query = useQuery(mailQueries.topic(id))

  if (query.data === undefined) {
    return query.isError ? (
      <EmptyState
        tier="page"
        title="This topic could not be read"
        description="It may be gone, or the mail gateway is unreachable."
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
            topic.organisation,
            `${mailDay(topic.firstAt, now)} – ${mailDay(topic.lastAt, now)}`,
            topic.state === 'closed' && 'closed',
          ]}
        />
        <Card>
          <Stack gap="xs">
            <Text size="sm">{topic.summary}</Text>
            <OriginalLink href={topic.appUrl} label="Open in the mail gateway" />
          </Stack>
        </Card>
        <Card>
          <Section
            title="Messages"
            subtitle={`${messageCountLabel(messages.length)}, oldest first`}
          >
            <div role="list">
              {messages.map((message) => (
                <div role="listitem" key={message.key} className={classes.item}>
                  <div className={classes.message}>
                    <div className={classes.head}>
                      <span className={classes.title}>{message.subject ?? '(no subject)'}</span>
                      <span className={classes.date}>{mailTime(message.date, now)}</span>
                    </div>
                    <div className={classes.meta}>{senderLabel(message)}</div>
                    <div className={classes.summary}>
                      {message.summary ?? 'Not summarized yet.'}
                    </div>
                    <OriginalLink href={message.appUrl} label="Open original" />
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
