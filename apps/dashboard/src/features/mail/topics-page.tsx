import { Box, Button, Card, Group, Stack, Text } from '@mantine/core'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { PageBar, PageSummary, Section } from 'basalt-ui'
import { FilterSet, ToggleFilter } from 'basalt-ui/controls'
import { VX } from 'basalt-ui/tokens'
import { HYPERDX_BLOCK_CLASS } from '../../lib/hyperdx-options'
import { mailQueries } from '../../lib/queries/mail'
import { useField } from '../../lib/use-field'
import { useNow } from '../../lib/use-now'
import { mailStore } from '../../lib/window-stores'
import { mailDay, messageCountLabel, needsMeOf, needsMeSentence, tierFacts } from './model'
import classes from './mail.module.css'

type Topic = {
  id: string
  title: string
  summary: string | null
  accounts: string[]
  needsMe: boolean
  lastAt: string | null
  messageCount: number
}

function TopicRow({ topic, now }: { topic: Topic; now: number }) {
  return (
    <div role="listitem" className={classes.item}>
      <Link to="/mail/$id" params={{ id: topic.id }} className={classes.row}>
        <div className={classes.head}>
          <span className={classes.title}>{topic.title}</span>
          <span className={classes.date}>{mailDay(topic.lastAt, now)}</span>
        </div>
        <div className={classes.meta}>
          {topic.needsMe && (
            <Text component="span" inherit c={VX.status.warn}>
              needs you ·{' '}
            </Text>
          )}
          {topic.accounts.join(', ')} · {messageCountLabel(topic.messageCount)}
        </div>
        {topic.summary && (
          <Text component="div" className={classes.summary} lineClamp={2}>
            {topic.summary}
          </Text>
        )}
      </Link>
    </div>
  )
}

/**
 * The owner's mail as topics, ranked by the mail core (open ones only, in its order). Low-importance
 * topics (newsletters, marketing, notifications) show only with "Show all".
 */
export function TopicsPage() {
  const now = useNow()
  const [showAll] = useField(mailStore.field.all)
  const query = useInfiniteQuery(mailQueries.topics(showAll))
  const digestQuery = useQuery(mailQueries.digest())
  const rows = query.data?.pages.flatMap((page) => page.rows)

  return (
    <>
      <PageBar
        filters={
          <FilterSet>
            <ToggleFilter field={mailStore.field.all} label="Show all" />
          </FilterSet>
        }
      />
      <Box className={HYPERDX_BLOCK_CLASS}>
        <Stack gap="md">
          {digestQuery.isPending ? (
            <PageSummary loading />
          ) : (
            <PageSummary
              sentence={
                digestQuery.data === undefined
                  ? 'Mail could not be read.'
                  : needsMeSentence(needsMeOf(digestQuery.data))
              }
              facts={[
                ...(digestQuery.data
                  ? [
                      `last ${digestQuery.data.days} days: ${tierFacts(digestQuery.data.counts).join(', ')}`,
                    ]
                  : []),
                showAll ? 'low importance included' : 'low importance hidden',
              ]}
            />
          )}
          <Card>
            <Section
              title="Open topics"
              {...(rows === undefined || query.hasNextPage ? {} : { count: rows.length })}
              query={{
                data: rows,
                isError: query.isError,
                error: query.error,
                fetchStatus: query.fetchStatus,
                refetch: () => void query.refetch(),
              }}
              empty={{
                title: 'No open topics',
                ...(showAll ? {} : { description: 'Show all also lists low-importance mail.' }),
              }}
            >
              <div role="list">
                {rows?.map((topic) => (
                  <TopicRow key={topic.id} topic={topic} now={now} />
                ))}
              </div>
              {query.hasNextPage && (
                <Group justify="center">
                  <Button
                    variant="default"
                    loading={query.isFetchingNextPage}
                    onClick={() => void query.fetchNextPage()}
                  >
                    Load more
                  </Button>
                </Group>
              )}
            </Section>
          </Card>
        </Stack>
      </Box>
    </>
  )
}
