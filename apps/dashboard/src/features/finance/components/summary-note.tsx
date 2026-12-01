import { Text } from '@mantine/core'
import { EmptyState } from 'basalt-ui'
import { FinanceApiError } from '../api/client'
import { dateTime } from '../lib/time'
import { FinanceBar } from './finance-bar'
import { UnlockForm } from './unlock-form'

/** Says what a locked page is drawn from, and how old it is. */
export function SummaryNote({
  generatedAt,
  depotIncomplete = false,
}: {
  generatedAt: string | undefined
  /** The summary left an instrument out of the depot value, so the depot reads too low. */
  depotIncomplete?: boolean
}) {
  return (
    <Text size="xs" c="dimmed">
      {generatedAt === undefined
        ? 'Vault locked: charts and totals come from the summary.'
        : `Vault locked: charts and totals as of ${dateTime(generatedAt)}. Details need the unlock.`}
      {depotIncomplete && ' The depot value leaves out an instrument whose price is missing.'}
    </Text>
  )
}

/** A summary that was never written (the service builds it on an unlock or a sync). */
export const isNoSummary = (error: unknown): boolean =>
  error instanceof FinanceApiError && error.status === 404

export function NoSummaryState() {
  return (
    <>
      <FinanceBar />
      <EmptyState
        tier="page"
        title="No summary yet"
        description="Charts and totals are built when the vault is unlocked or synced. Unlock it once."
        action={<UnlockForm />}
      />
    </>
  )
}
