import { Box } from '@mantine/core'
import { EmptyState } from 'basalt-ui'
import { FinanceBar } from './finance-bar'
import { UnlockForm } from './unlock-form'
import classes from './finance.module.css'

type LockedSectionProps = {
  /** What is behind the lock: "Bookings", "Depot positions". */
  what: string
  /** Why it stays behind the lock, in a clause. */
  why?: string
}

/**
 * The place of a section whose rows only the open vault can read: one compact unlock control in
 * place of the data, so a glance at the charts needs no unlock and the details are one key away.
 */
export function LockedSection({ what, why }: LockedSectionProps) {
  return (
    <EmptyState
      tier="section"
      title={`${what} are locked`}
      description={why ?? 'These rows stay encrypted until you unlock the vault.'}
      action={<UnlockForm />}
    />
  )
}

/** A page with no summary view at all: the bar and the one lock. */
export function LockedPage(props: LockedSectionProps) {
  return (
    <Box className={classes.page}>
      <FinanceBar />
      <LockedSection {...props} />
    </Box>
  )
}
