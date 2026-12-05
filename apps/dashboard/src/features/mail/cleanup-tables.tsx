/** The three tables of the Mail cleanup page. Every action that touches mail goes through a preview first. */
import { Stack, Text } from '@mantine/core'
import { IconArchive, IconArchiveOff, IconEye, IconMailOff, IconTrash } from '@tabler/icons-react'
import { BasaltDataTable, createColumnHelper } from 'basalt-ui/table'
import type { UseQueryResult } from '@tanstack/react-query'
import type { Batch, BatchAction, ReportRow, Rule } from '../../lib/queries/mail-cleanup'
import { useNow } from '../../lib/use-now'
import { ACTION_LABEL, OFFER_LABEL, megabytes, percent, ruleLabel } from './cleanup-model'
import { mailDay } from './model'

/** What a table reads of a query: a `useQuery` result, or one with its rows narrowed. */
export type TableQuery<T> = Pick<
  UseQueryResult<T[]>,
  'data' | 'isError' | 'error' | 'fetchStatus'
> & { refetch: () => unknown }

function Target({ title, account, detail }: { title: string; account: string; detail?: string }) {
  return (
    <Stack gap={0} maw={360}>
      <Text size="sm" fw={500} lineClamp={1}>
        {title}
      </Text>
      {detail ? (
        <Text size="xs" c="dimmed" lineClamp={1}>
          {detail}
        </Text>
      ) : null}
      <Text size="xs" c="dimmed" lineClamp={1}>
        {account}
      </Text>
    </Stack>
  )
}

const reportCol = createColumnHelper<ReportRow>()

export function ReportTable({
  title,
  query,
  empty,
  busy,
  onPropose,
  onKeep,
}: {
  title: string
  query: TableQuery<ReportRow>
  empty: string
  busy: boolean
  onPropose: (row: ReportRow, action: BatchAction) => void
  onKeep: (row: ReportRow) => void
}) {
  const now = useNow()
  const kept = (row: ReportRow) => row.rule?.action === 'keep'
  const noOneClick = (row: ReportRow) => busy || kept(row) || row.unsubscribe !== 'one_click'
  const columns = [
    reportCol.accessor('key', {
      header: 'Sender or list',
      meta: { priority: 0, kind: 'text' },
      cell: (c) => (
        <Target
          title={c.getValue()}
          account={c.row.original.account}
          detail={c.row.original.sampleSubjects.join(' · ')}
        />
      ),
    }),
    reportCol.accessor('messages', {
      header: 'Messages',
      sortFn: 'basic',
      meta: { align: 'right', priority: 1 },
    }),
    reportCol.accessor('bytes', {
      header: 'Size',
      sortFn: 'basic',
      meta: { align: 'right', priority: 4 },
      cell: (c) => megabytes(c.getValue()),
    }),
    reportCol.accessor('unreadShare', {
      header: 'Unread',
      sortFn: 'basic',
      meta: { align: 'right', priority: 5 },
      cell: (c) => percent(c.getValue()),
    }),
    reportCol.accessor((row) => row.lastDate ?? '', {
      id: 'last',
      header: 'Last mail',
      meta: { priority: 3 },
      cell: (c) => mailDay(c.getValue(), now),
    }),
    reportCol.accessor((row) => row.lastReplyAt ?? '', {
      id: 'replied',
      header: 'You replied',
      meta: { priority: 7 },
      cell: (c) => (c.getValue() ? mailDay(c.getValue(), now) : 'never'),
    }),
    reportCol.accessor('unsubscribe', {
      header: 'Unsubscribe',
      meta: { priority: 2 },
      cell: (c) => OFFER_LABEL[c.getValue()],
    }),
    reportCol.accessor((row) => (row.rule ? ruleLabel(row.rule.action) : ''), {
      id: 'rule',
      header: 'Decision',
      meta: { priority: 6 },
    }),
  ]

  return (
    <BasaltDataTable
      title={title}
      data={query.data ?? []}
      columns={columns}
      query={query}
      getRowId={(row) => `${row.account} ${row.kind} ${row.key}`}
      rowLabel={(row) => row.key}
      rowActions={[
        {
          key: 'trash',
          label: ACTION_LABEL.trash,
          icon: <IconTrash size={16} />,
          onClick: (row) => onPropose(row, 'trash'),
          disabled: (row) => busy || kept(row),
        },
        {
          key: 'unsubscribe',
          label: ACTION_LABEL.unsubscribe,
          icon: <IconMailOff size={16} />,
          onClick: (row) => onPropose(row, 'unsubscribe'),
          disabled: noOneClick,
        },
        {
          key: 'both',
          label: ACTION_LABEL.trash_unsubscribe,
          icon: <IconMailOff size={16} />,
          onClick: (row) => onPropose(row, 'trash_unsubscribe'),
          disabled: noOneClick,
        },
        {
          key: 'keep',
          label: 'Keep',
          icon: <IconArchive size={16} />,
          onClick: onKeep,
          disabled: (row) => busy || kept(row),
        },
      ]}
      emptyState={
        <Text size="sm" c="dimmed">
          {empty}
        </Text>
      }
    />
  )
}

const batchCol = createColumnHelper<Batch>()

/** `results` adds what each batch did, one column per group of messages. */
export function BatchTable({
  title,
  query,
  results,
  empty,
  onOpen,
}: {
  title: string
  query: TableQuery<Batch>
  results: boolean
  empty: string
  onOpen: (id: number) => void
}) {
  const now = useNow()
  const target = batchCol.accessor('key', {
    header: 'Sender or list',
    meta: { priority: 0, kind: 'text' },
    cell: (c) => (
      <Target
        title={c.getValue()}
        account={c.row.original.account}
        detail={ACTION_LABEL[c.row.original.action]}
      />
    ),
  })
  const count = batchCol.accessor('count', {
    header: 'Messages',
    sortFn: 'basic',
    meta: { align: 'right', priority: 1 },
  })
  const columns = results
    ? [
        target,
        batchCol.accessor('status', { header: 'Status', meta: { priority: 2 } }),
        count,
        batchCol.accessor('trashed', {
          header: 'Trashed',
          sortFn: 'basic',
          meta: { align: 'right', priority: 3 },
        }),
        batchCol.accessor('failed', {
          header: 'Refused',
          sortFn: 'basic',
          meta: { align: 'right', priority: 4 },
        }),
        batchCol.accessor((row) => row.unsubscribeStatus ?? '—', {
          id: 'unsubscribeStatus',
          header: 'Unsubscribe',
          meta: { priority: 5 },
        }),
        batchCol.accessor((row) => row.executedAt ?? row.createdAt, {
          id: 'when',
          header: 'When',
          meta: { priority: 6 },
          cell: (c) => mailDay(c.getValue(), now),
        }),
      ]
    : [
        target,
        count,
        batchCol.accessor('proposedBy', { header: 'Proposed by', meta: { priority: 2 } }),
        batchCol.accessor('createdAt', {
          header: 'Proposed',
          meta: { priority: 3 },
          cell: (c) => mailDay(c.getValue(), now),
        }),
      ]

  return (
    <BasaltDataTable
      title={title}
      data={query.data ?? []}
      columns={columns}
      query={query}
      getRowId={(row) => String(row.id)}
      rowLabel={(row) => row.key}
      onRowActivate={(row) => onOpen(row.id)}
      rowActions={[
        {
          key: 'open',
          label: results ? 'Open' : 'Review',
          icon: <IconEye size={16} />,
          onClick: (row) => onOpen(row.id),
        },
      ]}
      emptyState={
        <Text size="sm" c="dimmed">
          {empty}
        </Text>
      }
    />
  )
}

const ruleCol = createColumnHelper<Rule>()

export function RuleTable({
  query,
  busy,
  onArchive,
  onRemove,
}: {
  query: TableQuery<Rule>
  busy: boolean
  onArchive: (rule: Rule, archive: boolean) => void
  onRemove: (rule: Rule) => void
}) {
  const columns = [
    ruleCol.accessor('key', {
      header: 'Sender or list',
      meta: { priority: 0, kind: 'text' },
      cell: (c) => <Target title={c.getValue()} account={c.row.original.account} />,
    }),
    ruleCol.accessor((rule) => ruleLabel(rule.action), {
      id: 'action',
      header: 'Decision',
      meta: { priority: 1 },
    }),
    ruleCol.accessor((rule) => (rule.action === 'keep' ? 'no' : 'yes'), {
      id: 'noise',
      header: 'New mail is noise',
      meta: { priority: 3 },
    }),
    ruleCol.accessor((rule) => (rule.archive ? 'on' : 'off'), {
      id: 'archive',
      header: 'Archive on arrival',
      meta: { priority: 2 },
    }),
  ]

  return (
    <BasaltDataTable
      title="Rules"
      data={query.data ?? []}
      columns={columns}
      query={query}
      getRowId={(rule) => String(rule.id)}
      rowLabel={(rule) => rule.key}
      rowActions={[
        {
          key: 'archive',
          label: 'Archive on arrival',
          icon: <IconArchive size={16} />,
          onClick: (rule) => onArchive(rule, true),
          disabled: (rule) => busy || rule.archive || rule.action === 'keep',
        },
        {
          key: 'unarchive',
          label: 'Stop archiving',
          icon: <IconArchiveOff size={16} />,
          onClick: (rule) => onArchive(rule, false),
          disabled: (rule) => busy || !rule.archive,
        },
        {
          key: 'remove',
          label: 'Remove rule',
          icon: <IconTrash size={16} />,
          danger: true,
          onClick: onRemove,
          disabled: () => busy,
        },
      ]}
      emptyState={
        <Text size="sm" c="dimmed">
          No rules yet. Trashing or unsubscribing from a sender creates one.
        </Text>
      }
    />
  )
}
