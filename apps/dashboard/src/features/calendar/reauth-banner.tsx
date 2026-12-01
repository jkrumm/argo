import { Alert, Anchor, Text } from '@mantine/core'
import { IconAlertTriangle } from '@tabler/icons-react'
import { GOOGLE_REAUTH_URL } from './sign-in'

/** The one place that asks for a new Google consent, on Today and the calendar page. */
export function GoogleReauthBanner() {
  return (
    <Alert color="yellow" icon={<IconAlertTriangle size={18} />} title="Google sign-in expired">
      <Text size="sm">
        Google calendar events are missing until you sign in again.{' '}
        <Anchor href={GOOGLE_REAUTH_URL} target="_blank" rel="noreferrer" size="sm">
          Re-authorize Google
        </Anchor>
      </Text>
    </Alert>
  )
}
