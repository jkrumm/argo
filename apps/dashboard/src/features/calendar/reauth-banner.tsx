import { Alert, Anchor, Text } from '@mantine/core'
import { IconAlertTriangle } from '@tabler/icons-react'
import { reauthUrlOf } from '../../lib/auth'

/** The one place that asks for a new Google consent, on Today and the calendar page; the link is the mail core's. */
export function GoogleReauthBanner({ error }: { error: unknown }) {
  const url = reauthUrlOf(error)
  return (
    <Alert color="yellow" icon={<IconAlertTriangle size={18} />} title="Google sign-in expired">
      <Text size="sm">
        Google calendar events are missing until you sign in again.{' '}
        {url && (
          <Anchor href={url} target="_blank" rel="noreferrer" size="sm">
            Re-authorize Google
          </Anchor>
        )}
      </Text>
    </Alert>
  )
}
