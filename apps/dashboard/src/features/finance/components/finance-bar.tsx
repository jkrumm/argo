import { PageBar } from 'basalt-ui'
import type { ComponentProps, ReactNode } from 'react'
import { useVaultBarProps, useVaultLocked } from '../lib/vault'

type FinanceBarProps = {
  filters?: ReactNode | undefined
  filtersEnd?: ComponentProps<typeof PageBar>['filtersEnd'] | undefined
}

/**
 * The page bar of every finance page: the sync control (last sync age, "syncing…", error in the
 * danger tone), Lock, and whatever filters the page adds. One component so no page can forget the
 * vault controls. A locked vault has neither to offer: the unlock sits in the page where its rows would be.
 */
export function FinanceBar({ filters, filtersEnd }: FinanceBarProps) {
  const vault = useVaultBarProps()
  const locked = useVaultLocked()
  return (
    <PageBar
      {...(!locked && vault)}
      {...(filters !== undefined && { filters })}
      {...(filtersEnd !== undefined && { filtersEnd })}
    />
  )
}
