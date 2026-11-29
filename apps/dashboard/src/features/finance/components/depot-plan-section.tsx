import { Badge, Card, Group, Stack, Text } from '@mantine/core'
import { Section, StatGroup } from 'basalt-ui'
import { BasaltDataTable, createColumnHelper } from 'basalt-ui/table'
import type { DepotPlan, DepotPlanChange, DepotTrade } from '../api/types'
import type { usePlans } from '../api/queries'
import {
  changeWords,
  currentPlan,
  investedSplit,
  nextExecution,
  planAmount,
  planChanges,
  planHeadline,
  planMonths,
  rhythmWord,
  shortDay,
  stateWord,
} from '../lib/depot-plan'
import type { Bought, PlanMonthRow } from '../lib/depot-plan'
import { eurDe, isoDayDe } from '../lib/depot-number'

const changeCol = createColumnHelper<DepotPlanChange>()
const monthCol = createColumnHelper<PlanMonthRow>()

const MONTH_STATUS: Record<PlanMonthRow['status'], string> = {
  executed: 'Executed',
  pending: 'Pending',
  missed: 'Missed',
  paused: 'Paused',
}

const monthName = new Intl.DateTimeFormat('de-DE', {
  timeZone: 'UTC',
  month: 'long',
  year: 'numeric',
})
const monthText = (month: string): string => monthName.format(new Date(`${month}-01T00:00:00Z`))

const dayText = (day: number | null): string => (day === null ? '—' : `${day}.`)

/** The savings plan in one line, over the chart and over Details of the instrument it buys. Nothing for an ended plan. */
export function PlanCard({ plans, today }: { plans: readonly DepotPlan[]; today: string }) {
  const plan = currentPlan(plans)
  if (plan === null) return null
  return (
    <Card data-shot="depot-plan-card">
      <Group justify="space-between" wrap="wrap" gap="xs">
        <Text size="sm" fw={500}>
          {planHeadline(plan, today)}
        </Text>
        <Badge variant="light" color={plan.state === 'paused' ? 'yellow' : 'gray'}>
          {stateWord(plan.state)}
        </Badge>
      </Group>
    </Card>
  )
}

const boughtText = ({ count }: Bought): string => `${count} ${count === 1 ? 'buy' : 'buys'}`

const CHANGE_COLUMNS = [
  changeCol.accessor('valid_from', {
    header: 'From',
    cell: (c) => isoDayDe(c.getValue()),
  }),
  changeCol.accessor('change', { header: 'Change', cell: (c) => changeWords(c.getValue()) }),
  changeCol.accessor('amount_cents', {
    header: 'Amount',
    meta: { align: 'right' },
    cell: (c) => planAmount(c.getValue()),
  }),
  changeCol.accessor('rhythm', {
    header: 'Rhythm',
    meta: { priority: 2 },
    cell: (c) => rhythmWord(c.getValue()),
  }),
  changeCol.accessor('day', {
    header: 'Day',
    meta: { align: 'right', priority: 3 },
    cell: (c) => dayText(c.getValue()),
  }),
  changeCol.accessor('state', { header: 'State', cell: (c) => stateWord(c.getValue()) }),
]

const MONTH_COLUMNS = [
  monthCol.accessor('month', { header: 'Month', cell: (c) => monthText(c.getValue()) }),
  monthCol.accessor('due_on', {
    header: 'Due',
    meta: { priority: 2 },
    cell: (c) => isoDayDe(c.getValue()),
  }),
  monthCol.accessor('status', {
    header: 'Status',
    cell: (c) => (
      <Text span inherit {...(c.getValue() === 'missed' && { c: 'red' })}>
        {MONTH_STATUS[c.getValue()]}
      </Text>
    ),
  }),
  monthCol.accessor('expected_cents', {
    header: 'Expected',
    meta: { align: 'right' },
    cell: (c) => eurDe(c.getValue(), true),
  }),
  monthCol.accessor('executed_cents', {
    header: 'Executed',
    meta: { align: 'right' },
    cell: (c) => eurDe(c.getValue(), true),
  }),
]

/**
 * The savings plan in Details: what it bought against the single orders, the history of its terms (every plan life) and each
 * expected month against what was executed. Read only: the plan is changed at ING.
 */
export function PlanSection({
  plans,
  trades,
  tradesPending,
  query,
  today,
}: {
  /** Every plan life of the instrument. */
  plans: readonly DepotPlan[]
  /** Undefined while the trades have not been read, also when the read failed: then there is nothing to total. */
  trades: readonly DepotTrade[] | undefined
  tradesPending: boolean
  query: ReturnType<typeof usePlans>
  today: string
}) {
  if (plans.length === 0) return null
  const split = trades === undefined ? null : investedSplit(trades)
  const missing = split === null && !tradesPending
  const current = currentPlan(plans)
  const next = current === null ? null : nextExecution(current, today)
  const changes = planChanges(plans)
  const months = planMonths(plans)
  return (
    <Section
      title="Sparplan"
      subtitle="As last read from ING. It is changed or paused at ING only."
    >
      <Stack gap="sm" data-shot="depot-plan">
        <StatGroup
          variant="strip"
          label="Bought by the plan and by single orders"
          cols={2}
          cells={[
            {
              key: 'plan',
              caption: 'Invested by plan',
              value: split === null ? null : eurDe(split.plan.cents),
              ...(split !== null && { footer: boughtText(split.plan) }),
              ...(missing && { footer: 'the trades did not load' }),
              loading: tradesPending,
            },
            {
              key: 'single',
              caption: 'By single orders',
              value: split === null ? null : eurDe(split.single.cents),
              ...(split !== null && { footer: boughtText(split.single) }),
              ...(missing && { footer: 'the trades did not load' }),
              loading: tradesPending,
            },
          ]}
        />
        <div data-shot="depot-plan-months">
          <BasaltDataTable
            title="Executions by month"
            data={months}
            columns={MONTH_COLUMNS}
            getRowId={(m) => `${m.plan_id}:${m.due_on}`}
            query={query}
            skeletonRows={3}
            emptyState={
              next === null
                ? 'No execution was due yet.'
                : `No execution was due yet; the next is ${shortDay(next)}`
            }
            renderCard={(m) => (
              <Stack gap={2}>
                <Group justify="space-between" wrap="nowrap" gap="sm">
                  <Text size="sm" fw={500}>
                    {monthText(m.month)}
                  </Text>
                  <Text size="sm">{MONTH_STATUS[m.status]}</Text>
                </Group>
                <Text size="xs" c="dimmed">
                  {`expected ${eurDe(m.expected_cents, true)}, executed ${eurDe(m.executed_cents, true)}`}
                </Text>
              </Stack>
            )}
          />
        </div>
        <div data-shot="depot-plan-history">
          <BasaltDataTable
            title="History of the plan"
            data={changes}
            columns={CHANGE_COLUMNS}
            getRowId={(c) => String(c.id)}
            query={query}
            skeletonRows={2}
            emptyState="No change is recorded."
            renderCard={(c) => (
              <Stack gap={2}>
                <Group justify="space-between" wrap="nowrap" gap="sm">
                  <Text size="sm" fw={500}>
                    {`${isoDayDe(c.valid_from)} · ${changeWords(c.change)}`}
                  </Text>
                  <Text size="sm">{planAmount(c.amount_cents)}</Text>
                </Group>
                <Text size="xs" c="dimmed">
                  {`${rhythmWord(c.rhythm)}, ${stateWord(c.state)}`}
                </Text>
              </Stack>
            )}
          />
        </div>
      </Stack>
    </Section>
  )
}
