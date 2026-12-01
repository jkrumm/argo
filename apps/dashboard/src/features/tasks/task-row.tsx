import { ActionIcon, Box, Group, Text } from '@mantine/core'
import { overlays } from 'basalt-ui/commands'
import { VX } from 'basalt-ui/tokens'
import { IconCircle, IconTrash } from '@tabler/icons-react'
import { dayLabel, shortDate } from '../calendar/derive'
import { priorityLabel, type BucketKey, type TaskItem } from './model'
import classes from './tasks.module.css'

const clock = (ms: number) =>
  new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' }).format(ms)

/** `Mon 7 Dec · 10:30`; the day is left out where the group already says it is today. */
function dueText(task: TaskItem, bucket: BucketKey): string {
  const parts = [
    task.dueKey === null
      ? 'no date'
      : bucket === 'today'
        ? null
        : bucket === 'week'
          ? dayLabel(task.dueKey)
          : shortDate(task.dueKey),
    task.dueAtMs === null ? null : clock(task.dueAtMs),
  ]
  return parts.filter(Boolean).join(' · ')
}

export function TaskRow({
  task,
  bucket,
  onComplete,
  onDelete,
}: {
  task: TaskItem
  bucket: BucketKey
  onComplete: (task: TaskItem) => void
  onDelete: (task: TaskItem) => void
}) {
  const priority = priorityLabel(task.priority)
  const due = dueText(task, bucket)

  function confirmDelete() {
    void overlays.confirm({
      title: 'Delete task',
      body: <Text size="sm">Delete “{task.title}” in TickTick? This cannot be undone.</Text>,
      confirmLabel: 'Delete',
      cancelLabel: 'Cancel',
      danger: true,
      onConfirm: () => onDelete(task),
    })
  }

  return (
    <div role="listitem" className={classes.row}>
      <ActionIcon
        variant="subtle"
        color="gray"
        aria-label={`Complete ${task.title}`}
        title="Complete"
        onClick={() => onComplete(task)}
      >
        <IconCircle size={18} />
      </ActionIcon>
      <Box className={classes.body}>
        <div className={classes.title} title={task.title}>
          {task.title}
        </div>
        {priority !== null && <div className={classes.meta}>{priority} priority</div>}
      </Box>
      <Group gap="xs" wrap="nowrap">
        <Text
          component="span"
          size="xs"
          c={bucket === 'overdue' ? VX.status.bad : 'dimmed'}
          className={classes.due}
        >
          {due}
        </Text>
        <ActionIcon
          variant="subtle"
          color="gray"
          aria-label={`Delete ${task.title}`}
          title="Delete"
          onClick={confirmDelete}
        >
          <IconTrash size={16} />
        </ActionIcon>
      </Group>
    </div>
  )
}
