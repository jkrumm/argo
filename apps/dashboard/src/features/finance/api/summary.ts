import { queryOptions, useQuery } from '@tanstack/react-query'
import { financeGet } from './client'
import type { AccountKind, Month, NetWorthMonth } from './types'

/** What a depot instrument is for the summary; `other` when the market store does not say. */
export type SummaryAssetClass = 'stock' | 'etf' | 'etc' | 'coin' | 'other'

/**
 * `GET /api/summary` (finances `docs/service.md` §Summary): the aggregates-only document `fin serve`
 * writes outside the vault on every unlock and sync. It answers while the vault is locked, so it is
 * the only data a locked page draws. Months are `YYYY-MM`, amounts integer cents.
 */
export type FinSummary = {
  /** ISO time of the build; the document is as old as the last unlock or sync. */
  generated_at: string
  last_sync_at: string | null
  net_worth: { latest: NetWorthMonth | null; series: NetWorthMonth[] }
  /** Month-end balances per account under its display name; no account id. */
  accounts: {
    name: string
    kind: AccountKind
    series: { month: Month; balance_cents: number; extrapolated: 0 | 1 }[]
  }[]
  /** Expense per category and budget month, the last 24 months; spending is negative. */
  spend: { month: Month; category: string | null; label: string | null; amount_cents: number }[]
  /** Depot value per day, in total and per asset class; null when no price could be read. */
  depot: {
    series: {
      day: string
      value_cents: number
      by_class: Partial<Record<SummaryAssetClass, number>>
    }[]
    /** An instrument is left out or counted as zero, so the values are too low. */
    incomplete: boolean
  } | null
  /** The current budget month: spent (negative) and still due (negative), one number each. */
  budget: { month: Month; spent_cents: number; still_due_cents: number }
}

export const SUMMARY_KEY = ['finance', 'summary'] as const

/**
 * Outside `FINANCE_DATA` on purpose: it is not decrypted vault data, so a lock does not drop it. It
 * only changes on an unlock or a sync, so a minute keeps a tab left open honest.
 */
export const summaryOptions = queryOptions({
  queryKey: SUMMARY_KEY,
  queryFn: () => financeGet<FinSummary>('/summary'),
  staleTime: 60_000,
})

export const useSummary = () => useQuery(summaryOptions)
