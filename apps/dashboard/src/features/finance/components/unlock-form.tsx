import { Button, Group, PasswordInput, Stack, TextInput, VisuallyHidden } from '@mantine/core'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { IconLockOpen } from '@tabler/icons-react'
import { useRef, useState, type FormEvent } from 'react'
import { clearToken, safeRedirect } from '../../../lib/auth'
import { FINANCE_STATUS_KEY } from '../api/client'
import { statusOptions, unlockVault } from '../api/status'
import { dateTime } from '../lib/time'

/** The account name 1Password stores the vault key under; the form carries it so autofill matches. */
const VAULT_USERNAME = 'finances-vault'

/**
 * The one way in to a locked vault. A real login form (a hidden read-only username plus a password
 * field named `password`) so 1Password offers the vault key on the MacBook and the iPhone.
 *
 * The key lives only in the uncontrolled input: it is read from the form on submit, sent once, and
 * the field is cleared before the answer arrives. It is never put in React state, a query or
 * mutation (their variables outlive the call), storage or a log line.
 *
 * Unlocking flips the status query, which swaps every locked page and section to its full view in
 * place: no reload, and every unlock form on the page goes with it.
 */
export function UnlockForm() {
  const queryClient = useQueryClient()
  const router = useRouter()
  const status = useQuery({ ...statusOptions, refetchInterval: false })
  const form = useRef<HTMLFormElement>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const element = form.current
    if (element === null || pending) return
    const field = element.elements.namedItem('password')
    if (!(field instanceof HTMLInputElement)) return
    const key = field.value.trim()
    field.value = ''
    if (key === '') return

    setPending(true)
    setMessage(null)
    const outcome = await unlockVault(key)
    setPending(false)
    switch (outcome.kind) {
      case 'unlocked':
        await queryClient.invalidateQueries({ queryKey: FINANCE_STATUS_KEY })
        return
      case 'wrong-key':
        setMessage('That is not the vault key.')
        return
      case 'throttled':
        setMessage(
          outcome.blockedUntil === null
            ? 'Too many wrong keys. Unlocking is paused for a while.'
            : `Too many wrong keys. Unlocking is paused until ${dateTime(outcome.blockedUntil)}.`,
        )
        void queryClient.invalidateQueries({ queryKey: FINANCE_STATUS_KEY })
        return
      case 'unauthorized': {
        // Argo's own session expired: the same exit every other page takes on a 401.
        clearToken()
        const { href } = router.state.location
        void router.navigate({ to: '/login', search: { redirect: safeRedirect(href) } })
        return
      }
      case 'failed':
        setMessage(`Unlocking failed (HTTP ${outcome.status}).`)
        return
      case 'unavailable':
        setMessage('The finance service is not reachable. Try again in a moment.')
        return
    }
  }

  const blockedUntil = status.data?.locked === true ? status.data.unlock_blocked_until : null
  const blocked =
    blockedUntil === null ? null : `Unlocking is paused until ${dateTime(blockedUntil)}.`

  return (
    <form ref={form} onSubmit={(event) => void submit(event)} autoComplete="on">
      <Stack gap="xs">
        <VisuallyHidden>
          <TextInput
            aria-label="Vault"
            name="username"
            value={VAULT_USERNAME}
            readOnly
            tabIndex={-1}
            autoComplete="username"
          />
        </VisuallyHidden>
        <Group gap="xs" align="flex-start" wrap="nowrap">
          <PasswordInput
            w={260}
            aria-label="Vault key"
            placeholder="Vault key"
            name="password"
            autoComplete="current-password"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            error={message ?? blocked ?? undefined}
          />
          <Button type="submit" leftSection={<IconLockOpen size={16} />} loading={pending}>
            Unlock
          </Button>
        </Group>
      </Stack>
    </form>
  )
}
