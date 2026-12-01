import { Box, Button, Text } from '@mantine/core'
import type { UseQueryResult } from '@tanstack/react-query'
import { useRef, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { BarList, DeltaBadge } from 'basalt-ui'
import { Bars, Sparkline } from 'basalt-ui/charts'
import type { BarsBar } from 'basalt-ui/charts'
import { BasaltDataTable, createColumnHelper } from 'basalt-ui/table'
import { VX } from 'basalt-ui/tokens'
import { useCategoryMonths, useMerchants, useMonthStatus } from '../api/queries'
import { useSummary } from '../api/summary'
import type { CategoryMonth, Category, Month, RangeQuery } from '../api/types'
import { FinanceBar } from '../components/finance-bar'
import { LockedSection } from '../components/locked-section'
import { isNoSummary, NoSummaryState, SummaryNote } from '../components/summary-note'
import { NoDataState } from '../components/no-data-state'
import { QueryCard } from '../components/query-card'
import { RangeBar } from '../components/range-bar'
import { NONE, merchantFilter, merchantLabel, topLabel, topOf } from '../lib/categories'
import { deltaEur, eur, eurCompact, gainTone } from '../lib/format'
import { everyNth, monthName, monthTick, monthsBetween } from '../lib/months'
import { useRange } from '../lib/use-range'
import { useVaultLocked } from '../lib/vault'
import { FINANCE_SPLIT } from '../../../lib/series'
import { FILTERS_CLEARED, finStore } from '../../../lib/window-stores'
import classes from '../components/finance.module.css'
import { useField } from '../../../lib/use-field'

const MERCHANTS_SHOWN = 12

type SpendRow = {
  key: string
  total: number
  perMonth: number
  monthly: number[]
  /** The last complete month of the range against the one before it; null without two. */
  change: number | null
}

/** Spending (positive cents) per top category and month of the range. */
function spendRows(
  rows: readonly CategoryMonth[],
  months: readonly Month[],
  complete: number,
): SpendRow[] {
  const byKey = new Map<string, Map<Month, number>>()
  for (const r of rows) {
    if (r.kind !== 'expense') continue
    const key = r.top_category ?? NONE
    const perMonth = byKey.get(key) ?? new Map<Month, number>()
    perMonth.set(r.month, (perMonth.get(r.month) ?? 0) - r.amount_cents)
    byKey.set(key, perMonth)
  }
  return [...byKey.entries()]
    .map(([key, perMonth]) => {
      const monthly = months.map((m) => perMonth.get(m) ?? 0)
      const total = monthly.reduce((sum, v) => sum + v, 0)
      const done = monthly.slice(0, complete)
      const last = done.at(-1)
      const before = done.at(-2)
      return {
        key,
        total,
        perMonth: Math.round(total / Math.max(months.length, 1)),
        monthly,
        change: last === undefined || before === undefined ? null : last - before,
      }
    })
    .filter((r) => r.total > 0)
    .toSorted((a, b) => b.total - a.total)
}

type MonthTotal = { month: Month; spent: number }

const BARS: BarsBar<MonthTotal>[] = [
  {
    key: 'spent',
    label: 'Spent',
    color: FINANCE_SPLIT.regular,
    getValue: (m) => m.spent,
    formatValue: eur,
  },
]

const col = createColumnHelper<SpendRow>()

type MerchantsContext = {
  focus: string
  focusLabel: string
  /** The spending of the focus (or of everything); null while the focus has none in the range. */
  total: number | null
  clearFocus: () => void
}

type SpendingViewProps = {
  bar: ReactNode
  note?: ReactNode
  range: RangeQuery | null
  /** The query behind the cards' pending and failed states. */
  cats: UseQueryResult
  /** The expense rows of the range, per category and month. */
  rows: CategoryMonth[] | undefined
  categories: readonly Category[] | undefined
  /** The last month of the range is still running: a change against it would read as a saving. */
  running: boolean
  /** The merchants card, or the lock that stands in for it: merchants are bookings. */
  merchants: (context: MerchantsContext) => ReactNode
}

function SpendingView({
  bar,
  note,
  range,
  cats,
  rows: monthRows,
  categories,
  running,
  merchants,
}: SpendingViewProps) {
  const merchantsRef = useRef<HTMLDivElement>(null)
  const [focus, setFocus] = useField(finStore.field.focus)

  const months = range === null ? [] : monthsBetween(range.from, range.to)
  const complete = running ? months.length - 1 : months.length
  const rows = spendRows(monthRows ?? [], months, complete)
  const grandTotal = rows.reduce((sum, r) => sum + r.total, 0)
  const focused = rows.find((r) => r.key === focus)
  const focusLabel =
    focus === '' ? 'all categories' : topLabel(categories, focus === NONE ? null : focus)
  const series: MonthTotal[] = months.map((m, i) => ({
    month: m,
    spent: (focused === undefined ? rows : [focused]).reduce(
      (sum, r) => sum + (r.monthly[i] ?? 0),
      0,
    ),
  }))
  const seriesTotal = series.reduce((sum, m) => sum + m.spent, 0)
  const lastChange = (series[complete - 1]?.spent ?? 0) - (series[complete - 2]?.spent ?? 0)
  const seriesAvg = Math.round(seriesTotal / Math.max(series.length, 1))

  const lastCompleteLabel =
    complete >= 2 ? `${monthTick(months[complete - 1] ?? '')} change` : 'Change'
  const columns = [
    col.accessor((r) => topLabel(categories, r.key === NONE ? null : r.key), {
      id: 'category',
      header: 'Category',
      sortFn: 'basic',
    }),
    col.accessor('total', {
      header: 'Total',
      sortFn: 'basic',
      meta: { align: 'right' },
      cell: (c) => eur(c.getValue()),
    }),
    col.accessor('perMonth', {
      header: 'Per month',
      sortFn: 'basic',
      meta: { align: 'right', priority: 2 },
      cell: (c) => eur(c.getValue()),
    }),
    col.accessor((r) => r.change ?? 0, {
      id: 'change',
      header: lastCompleteLabel,
      sortFn: 'basic',
      meta: { align: 'right', priority: 1 },
      cell: (c) => {
        const v = c.row.original.change
        return v === null || v === 0 ? (
          '—'
        ) : (
          <DeltaBadge value={v} polarity="up-bad" format={(d) => eur(Math.abs(d))} withGlyph />
        )
      },
    }),
    col.display({
      id: 'trend',
      header: 'Months',
      meta: { priority: 3 },
      cell: (c) => (
        <Sparkline
          ariaLabel={`Monthly spending, ${topLabel(categories, c.row.original.key === NONE ? null : c.row.original.key)}`}
          data={c.row.original.monthly}
          height={22}
          width={96}
          mark="bar"
          format={eur}
        />
      ),
    }),
  ]

  const toggle = (row: SpendRow) => {
    setFocus(focus === row.key ? '' : row.key)
    // On a phone the merchants sit below the list: bring them into view.
    const target = merchantsRef.current
    if (target !== null && target.getBoundingClientRect().top > window.innerHeight * 0.6) {
      target.scrollIntoView({ block: 'start', behavior: 'smooth' })
    }
  }

  return (
    <Box className={classes.page}>
      {bar}
      {note}
      <Box className={`${classes.split} ${classes.splitWide}`}>
        <BasaltDataTable
          title="Where does the money go?"
          {...(range !== null && {
            subtitle: `${monthName(range.from)} to ${monthName(range.to)}. Select a row to see its merchants.`,
          })}
          data={rows}
          columns={columns}
          getRowId={(r) => r.key}
          query={cats}
          skeletonRows={8}
          emptyState="No spending in the selected months."
          initialSorting={[{ id: 'total', desc: true }]}
          onRowActivate={toggle}
          renderCard={(r) => (
            <Box className={classes.booking}>
              <Text size="sm" fw={500} className={classes.merchant}>
                {topLabel(categories, r.key === NONE ? null : r.key)}
              </Text>
              <Text size="sm" className={classes.amount}>
                {eur(r.total)}
              </Text>
              <Text size="xs" c="dimmed" className={classes.meta}>
                {eur(r.perMonth)} a month
                {r.change === null || r.change === 0
                  ? ''
                  : ` · ${lastCompleteLabel} ${r.change > 0 ? '▲' : '▼'} ${eur(Math.abs(r.change))}`}
              </Text>
            </Box>
          )}
        />
        <Box ref={merchantsRef}>
          {merchants({
            focus,
            focusLabel,
            total: focused === undefined && focus !== '' ? null : (focused?.total ?? grandTotal),
            clearFocus: () => setFocus(''),
          })}
        </Box>
      </Box>
      <QueryCard
        title={`How did ${focusLabel} move month by month?`}
        info="Spending per budget month; the line is the average month of the selection."
        query={cats}
        empty={series.every((m) => m.spent === 0) ? 'No spending in the selected months.' : false}
        ghost="bars"
        facts={[
          { value: eur(seriesAvg), unit: 'a month', period: `average, ${series.length} months` },
          ...(complete < 2
            ? []
            : [
                {
                  value: deltaEur(lastChange),
                  unit: `${monthTick(months[complete - 1] ?? '')} vs the month before`,
                  tone: gainTone(-lastChange) ?? ('muted' as const),
                },
              ]),
        ]}
      >
        <Bars<MonthTotal, string>
          data={series}
          ariaLabel={`Spending on ${focusLabel} per month, in euros`}
          x={(m) => m.month}
          formatX={monthTick}
          xTicks={everyNth(
            series.map((m) => m.month),
            2,
          )}
          bars={BARS}
          y={{ format: eurCompact }}
          refLines={[{ value: seriesAvg, color: VX.muted, dashed: true, label: 'Average' }]}
          height={{ base: 220, regular: 280 }}
        />
      </QueryCard>
    </Box>
  )
}

/** Merchants are bookings summed: the open vault only. */
function MerchantsCard({
  context: { focus, focusLabel, total, clearFocus },
  range,
}: {
  context: MerchantsContext
  range: RangeQuery | null
}) {
  const filters = finStore.useValues()
  const merchants = useMerchants(
    range === null ? null : { ...range, ...(focus !== '' && { category: focus }) },
  )
  const merchantItems = (merchants.data ?? [])
    .filter((m) => m.amount_cents < 0)
    .toSorted((a, b) => a.amount_cents - b.amount_cents)
    .slice(0, MERCHANTS_SHOWN)
    .map((m) => ({
      key: m.merchant,
      label: merchantLabel(m.merchant),
      value: -m.amount_cents,
      secondary: (
        <Link
          className={classes.quietLink}
          to="/finance/transactions"
          search={{
            ...FILTERS_CLEARED,
            from: filters.from,
            to: filters.to,
            category: focus === NONE ? '' : focus,
            merchant: merchantFilter(m.merchant),
          }}
        >
          {m.n} {m.n === 1 ? 'booking' : 'bookings'}
        </Link>
      ),
    }))

  return (
    <QueryCard
      title={
        focus === '' ? 'Which merchants take the most?' : `Where exactly does ${focusLabel} go?`
      }
      info="Merchants summed over the selected months, largest first."
      query={merchants}
      empty={merchantItems.length === 0 ? 'No merchant spending in this selection.' : false}
      content
      actions={
        focus === '' ? undefined : (
          <Button variant="default" onClick={clearFocus}>
            All categories
          </Button>
        )
      }
      facts={
        total === null
          ? undefined
          : {
              value: eur(total),
              unit: 'spent',
              period: `${focusLabel}, ${range === null ? '' : `${monthTick(range.from)} to ${monthTick(range.to)}`}`,
            }
      }
    >
      <BarList
        label={`Top merchants of ${focusLabel}, in euros`}
        items={merchantItems}
        format={eur}
        loading={merchants.isPending}
        loadingRows={MERCHANTS_SHOWN}
      />
    </QueryCard>
  )
}

function UnlockedSpending() {
  const { range, noData, meta } = useRange()
  const cats = useCategoryMonths(range)
  const current = useMonthStatus('')
  if (noData) return <NoDataState />
  return (
    <SpendingView
      bar={<RangeBar />}
      range={range}
      cats={cats}
      rows={cats.data}
      categories={meta.data?.categories}
      // The running month is partial: a change against it would read as a saving that is just a date.
      running={
        current.data !== undefined && current.data.days_left > 0 && range?.to === current.data.month
      }
      merchants={(context) => <MerchantsCard context={context} range={range} />}
    />
  )
}

/** Locked: the summary's expenses per category and month; the merchants stay behind the unlock. */
function LockedSpending() {
  const summary = useSummary()
  if (isNoSummary(summary.error)) return <NoSummaryState />
  const data = summary.data
  const rows: CategoryMonth[] = (data?.spend ?? []).map((row) => ({
    month: row.month,
    category: row.category,
    top_category: row.category === null ? null : topOf(row.category),
    kind: 'expense',
    amount_cents: row.amount_cents,
    n: 0,
  }))
  const months = rows.map((row) => row.month).toSorted()
  const first = months.at(0)
  const last = months.at(-1)
  return (
    <SpendingView
      bar={<FinanceBar />}
      note={<SummaryNote generatedAt={data?.generated_at} />}
      range={first === undefined || last === undefined ? null : { from: first, to: last }}
      cats={summary}
      rows={rows}
      categories={undefined}
      running={last !== undefined && last === data?.budget.month}
      merchants={() => <LockedSection what="Merchants" />}
    />
  )
}

export function SpendingPage() {
  return useVaultLocked() ? <LockedSpending /> : <UnlockedSpending />
}
