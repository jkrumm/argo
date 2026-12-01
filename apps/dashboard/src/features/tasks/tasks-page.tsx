import { Box, Card, Group, Skeleton, Stack, Text } from '@mantine/core'
import { PageSummary, Section } from 'basalt-ui'
import { useNow } from '../../lib/use-now'
import { RetryButton } from '../calendar/retry-button'
import {
  BUCKET_LABEL,
  dayKeyOf,
  groupTasks,
  tasksSentence,
  type BucketKey,
  type TaskBucket,
} from './model'
import { useRemoveTask } from './mutations'
import { QuickAdd } from './quick-add'
import { TaskRow } from './task-row'
import { useTasks } from './use-tasks'
import classes from './tasks.module.css'

/** What is due now on the left, what is coming on the right. */
const COLUMNS: readonly (readonly BucketKey[])[] = [
  ['overdue', 'today'],
  ['week', 'later'],
]

const EMPTY_LABEL: Record<BucketKey, string> = {
  overdue: 'Nothing overdue.',
  today: 'Nothing due today.',
  week: 'Nothing due in the next 7 days.',
  later: 'Nothing later or undated.',
}

export function TasksPage() {
  const now = useNow()
  const { tasks, lists, state, retry, retrying } = useTasks()
  const remove = useRemoveTask()
  const buckets = groupTasks(tasks, lists, now)

  function card(bucket: TaskBucket) {
    return (
      <Card key={bucket.key}>
        <Section
          title={BUCKET_LABEL[bucket.key]}
          {...(state === 'ready' ? { count: bucket.count } : {})}
        >
          {state === 'loading' && bucket.count === 0 ? (
            <Skeleton height={48} />
          ) : bucket.count === 0 ? (
            <Text size="sm" c="dimmed">
              {state === 'error' ? 'Unknown: tasks failed to load.' : EMPTY_LABEL[bucket.key]}
            </Text>
          ) : (
            bucket.projects.map((project) => (
              <Box key={project.listId}>
                <div className={classes.project}>{project.name}</div>
                <div role="list">
                  {project.tasks.map((task) => (
                    <TaskRow
                      key={task.id}
                      task={task}
                      bucket={bucket.key}
                      onComplete={(t) => remove.mutate({ action: 'complete', task: t })}
                      onDelete={(t) => remove.mutate({ action: 'delete', task: t })}
                    />
                  ))}
                </div>
              </Box>
            ))
          )}
        </Section>
      </Card>
    )
  }

  return (
    <Stack gap="md" className={classes.root}>
      <Box data-shot="tasks-headline" data-shot-states="loading error empty">
        <PageSummary
          loading={state === 'loading'}
          sentence={state === 'error' ? 'Tasks failed to load.' : tasksSentence(buckets)}
        />
        {state === 'error' && (
          <Group gap="xs">
            <RetryButton onClick={retry} loading={retrying} label="Retry tasks" />
          </Group>
        )}
      </Box>
      {/* A new day remounts the form, so its default date follows the clock. */}
      <QuickAdd key={dayKeyOf(now)} />
      <div
        className={classes.columns}
        data-shot="task-groups"
        data-shot-states="loading error empty"
      >
        {COLUMNS.map((keys) => (
          <div key={keys.join()} className={classes.column}>
            {buckets.filter((bucket) => keys.includes(bucket.key)).map(card)}
          </div>
        ))}
      </div>
    </Stack>
  )
}
