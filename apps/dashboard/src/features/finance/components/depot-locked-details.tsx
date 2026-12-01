import { Stack } from '@mantine/core'
import { Lines, StackedArea } from 'basalt-ui/charts'
import type { ChartSeries } from 'basalt-ui/charts'
import { useSummary, type SummaryAssetClass } from '../api/summary'
import { eur, eurCompact } from '../lib/format'
import { dayMonth } from '../lib/months'
import { FINANCE_SPLIT, financeAccountColor } from '../../../lib/series'
import { LockedSection } from './locked-section'
import { QueryCard } from './query-card'
import { SummaryNote } from './summary-note'

type Day = {
  day: string
  value_cents: number
  by_class: Partial<Record<SummaryAssetClass, number>>
}

const CLASS_LABELS: Record<SummaryAssetClass, string> = {
  stock: 'Stocks',
  etf: 'ETFs',
  etc: 'ETPs',
  coin: 'Coins',
  other: 'Other',
}

const TOTAL: ChartSeries<Day>[] = [
  {
    key: 'total',
    label: 'Depot value',
    color: FINANCE_SPLIT.leftover,
    strokeWidth: 2.5,
    getValue: (d) => d.value_cents,
    formatValue: eur,
  },
]

const date = (day: string): Date => new Date(`${day}T00:00:00Z`)

/**
 * The Details view of a locked depot: the value over time from the summary, in total and by asset
 * class. Positions, trades, orders and plans are the vault's rows and wait behind the unlock.
 */
export function DepotLockedDetails() {
  const summary = useSummary()
  const depot = summary.data?.depot ?? null
  const days = depot?.series ?? []
  const classes = (Object.keys(CLASS_LABELS) as SummaryAssetClass[]).filter((c) =>
    days.some((d) => (d.by_class[c] ?? 0) !== 0),
  )
  const last = days.at(-1)
  return (
    <Stack gap="sm">
      <SummaryNote
        generatedAt={summary.data?.generated_at}
        depotIncomplete={depot?.incomplete === true}
      />
      <QueryCard
        title="How much is the depot worth?"
        info="Recorded trades times the stored closes, per day, back to the first trade."
        query={summary}
        empty={days.length === 0 ? 'No depot value in the summary yet.' : false}
        ghost="line"
        facts={
          last === undefined
            ? undefined
            : { value: eur(last.value_cents), period: dayMonth(last.day) }
        }
      >
        <Lines<Day, Date>
          data={days}
          ariaLabel="Depot value per day, in euros"
          x={(d) => date(d.day)}
          formatX={(d) => dayMonth(d.toISOString().slice(0, 10))}
          series={TOTAL}
          y={{ format: eurCompact }}
          height={{ base: 220, regular: 280 }}
        />
      </QueryCard>
      {classes.length > 1 && (
        <QueryCard
          title="Which kinds of holdings?"
          info="The depot value per asset class, stacked to the total."
          query={summary}
          empty={false}
          ghost="line"
        >
          <StackedArea<Day, Date>
            data={days}
            ariaLabel="Depot value per asset class and day, stacked, in euros"
            x={(d) => date(d.day)}
            formatX={(d) => dayMonth(d.toISOString().slice(0, 10))}
            series={classes.map((c, index) => ({
              key: c,
              label: CLASS_LABELS[c],
              color: financeAccountColor(index),
              getValue: (d: Day) => d.by_class[c] ?? 0,
              formatValue: eur,
            }))}
            y={{ format: eurCompact }}
            height={{ base: 200, regular: 240 }}
          />
        </QueryCard>
      )}
      <LockedSection what="Depot positions, trades and orders" />
    </Stack>
  )
}
