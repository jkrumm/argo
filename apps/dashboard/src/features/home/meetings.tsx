import { ActionIcon, Anchor, Card, Group, Stack, Text } from '@mantine/core'
import { Link } from '@tanstack/react-router'
import { Section } from 'basalt-ui'
import { IconCircle, IconVideo } from '@tabler/icons-react'
import { ScheduleRow } from '../../components/upstream/schedule-row'
import { isSafeHttpUrl } from '../../lib/safe-url'
import { shortDate } from '../calendar/derive'
import { RetryButton } from '../calendar/retry-button'
import type { TaskItem } from '../tasks/model'
import {
  agendaEntries,
  classLabels,
  meetingState,
  noMeetingsLabel,
  tasksLine,
  type Agenda,
  type AgendaEntry,
  type Meeting,
  type TaskFeed,
} from './model'

const SPLIT_LABEL = { work: 'Work', personal: 'Personal' } as const

const clock = (ms: number) =>
  new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' }).format(ms)

const meta = (m: Meeting) =>
  [SPLIT_LABEL[m.sourceClass], m.attendees > 1 ? `${m.attendees} people` : null]
    .filter(Boolean)
    .join(' · ')

function MeetingRow({ meeting, now }: { meeting: Meeting; now: number }) {
  const state = meetingState(meeting, now)
  // Only a meeting in progress earns a pill; the countdown to the next one is the strip's.
  const pill = state === 'now' ? 'now' : undefined
  const link = meeting.videoLink
  return (
    <ScheduleRow
      start={clock(meeting.startMs)}
      durationMin={meeting.durationMin}
      title={meeting.title}
      titleLines={2}
      meta={meta(meeting)}
      past={state === 'past'}
      {...(pill !== undefined && { pill })}
      {...(link !== null && isSafeHttpUrl(link)
        ? {
            action: (
              <ActionIcon
                component="a"
                href={link}
                target="_blank"
                rel="noreferrer"
                variant="subtle"
                color="gray"
                size="sm"
                aria-label="Join"
                title="Join"
              >
                <IconVideo size={16} />
              </ActionIcon>
            ),
          }
        : {})}
    />
  )
}

function TaskEntryRow({
  task,
  overdue,
  onComplete,
}: {
  task: TaskItem
  overdue: boolean
  onComplete: (task: TaskItem) => void
}) {
  const start =
    overdue && task.dueKey !== null
      ? shortDate(task.dueKey)
      : task.dueAtMs === null
        ? 'today'
        : clock(task.dueAtMs)
  return (
    <ScheduleRow
      start={start}
      note={overdue ? 'overdue' : 'task'}
      title={task.title}
      titleLines={2}
      meta={task.projectName}
      action={
        <ActionIcon
          variant="subtle"
          color="gray"
          size="sm"
          aria-label={`Complete ${task.title}`}
          title="Complete"
          onClick={() => onComplete(task)}
        >
          <IconCircle size={16} />
        </ActionIcon>
      }
    />
  )
}

function Entry({
  entry,
  now,
  onComplete,
}: {
  entry: AgendaEntry
  now: number
  onComplete: (task: TaskItem) => void
}) {
  switch (entry.kind) {
    case 'meeting':
      return <MeetingRow meeting={entry.meeting} now={now} />
    case 'allDay':
      return <ScheduleRow start="all day" title={entry.title} titleLines={2} />
    case 'task':
      return <TaskEntryRow task={entry.task} overdue={entry.overdue} onComplete={onComplete} />
  }
}

type Props = {
  /** `null` when a calendar feed has not answered and nothing else is known: the events are unknown, not none. */
  agenda: Agenda | null
  tasks: readonly TaskItem[]
  tasksFeed: TaskFeed
  now: number
  onComplete: (task: TaskItem) => void
  onRetryTasks: () => void
  retryingTasks: boolean
}

/** Today as one agenda: events and due tasks in time order, ended meetings dimmed. */
export function Meetings({
  agenda,
  tasks,
  tasksFeed,
  now,
  onComplete,
  onRetryTasks,
  retryingTasks,
}: Props) {
  const entries = agendaEntries(agenda, tasks, now)
  return (
    <Card>
      <Section title="Agenda" {...(agenda === null && { value: '—' })}>
        <Stack gap="sm" data-shot="meetings" data-shot-states="empty">
          {agenda === null ? (
            <Text size="sm" c="dimmed">
              Unknown: a calendar has not answered, so today's meetings cannot be listed.
            </Text>
          ) : agenda.meetings.length === 0 ? (
            <Text size="sm" c="dimmed">
              {noMeetingsLabel(agenda)}.
            </Text>
          ) : null}
          {entries.length > 0 && (
            <div role="list">
              {entries.map((entry) => (
                <Entry key={entry.key} entry={entry} now={now} onComplete={onComplete} />
              ))}
            </div>
          )}
          {agenda !== null && agenda.unavailable.length > 0 ? (
            <Text size="xs" c="dimmed">
              {classLabels(agenda.unavailable)} calendar unavailable: the agenda is incomplete.
            </Text>
          ) : null}
          <Group gap="xs">
            <Text size="sm" c="dimmed">
              {tasksLine(tasks, tasksFeed, now)}
            </Text>
            {tasksFeed === 'error' && (
              <RetryButton onClick={onRetryTasks} loading={retryingTasks} label="Retry tasks" />
            )}
            <Anchor component={Link} to="/tasks" size="sm">
              All tasks
            </Anchor>
          </Group>
        </Stack>
      </Section>
    </Card>
  )
}
