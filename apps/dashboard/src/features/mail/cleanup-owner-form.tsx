import { Button, Card, PasswordInput, Stack, Text } from '@mantine/core'
import { fieldKey, inputProps, useBasaltForm } from 'basalt-ui/forms'
import { z } from 'zod'
import { useAuthStore } from '../../lib/auth'

const OwnerKeySchema = z.object({
  ownerKey: z.string().trim().min(1, 'The owner key is required'),
})

/** Asked once per browser: the API bearer is shared with machine callers, so cleanup needs a second secret. */
export function CleanupOwnerForm() {
  const setOwnerKey = useAuthStore((s) => s.setOwnerKey)
  const refused = useAuthStore((s) => s.ownerKeyRefused)
  const form = useBasaltForm({ initialValues: { ownerKey: '' }, schema: OwnerKeySchema })

  return (
    <Card maw={480}>
      <form onSubmit={form.onSubmit(({ ownerKey }) => setOwnerKey(ownerKey.trim()))}>
        <Stack gap="sm">
          <Text size="sm" c="dimmed">
            Cleanup trashes and unsubscribes real mail, so it asks for the owner key on top of the
            API token. It is stored in this browser's localStorage and sent only to the cleanup
            routes.
          </Text>
          {refused ? (
            <Text size="sm" c="red">
              The stored owner key was refused. Enter it again.
            </Text>
          ) : null}
          <PasswordInput
            label="Owner key"
            description="1Password: vault mini, item argo, field OWNER_KEY"
            autoComplete="off"
            key={fieldKey(form, 'ownerKey')}
            {...inputProps(form, 'ownerKey')}
          />
          <Button type="submit">Open cleanup</Button>
        </Stack>
      </form>
    </Card>
  )
}
