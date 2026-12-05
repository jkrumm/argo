import { Alert, Button, Group, Loader, Modal, Stack, Table, Text } from '@mantine/core'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { emit } from 'basalt-ui/commands'
import { HYPERDX_BLOCK_CLASS } from '../../lib/hyperdx-options'
import {
  cleanupQueries,
  dismissBatch,
  executeBatch,
  type Batch,
} from '../../lib/queries/mail-cleanup'
import { useNow } from '../../lib/use-now'
import { ACTION_LABEL, batchOutcome } from './cleanup-model'
import { mailDay } from './model'

function BatchStatusAlert({ batch }: { batch: Batch }) {
  const outcome = batchOutcome(batch)
  if (outcome === null) return null
  const color =
    batch.status === 'failed'
      ? 'red'
      : batch.status !== 'executed'
        ? 'gray'
        : batch.failed > 0
          ? 'yellow'
          : 'green'
  return (
    <Alert color={color} variant="light">
      {outcome}
    </Alert>
  )
}

function BatchPreview({ batch, onClose }: { batch: Batch; onClose: () => void }) {
  const queryClient = useQueryClient()
  const now = useNow()
  const onError = (error: Error) => emit('mail:error', { message: error.message })
  const refresh = () => queryClient.invalidateQueries({ queryKey: cleanupQueries.all() })
  const run = useMutation({
    mutationFn: () => executeBatch(batch.id),
    onError,
    onSettled: refresh,
  })
  const dismiss = useMutation({
    mutationFn: () => dismissBatch(batch.id),
    onSuccess: onClose,
    onError,
    onSettled: refresh,
  })
  const rest = batch.count - batch.sample.length

  return (
    <Stack gap="sm">
      <Text size="sm">
        <b>{ACTION_LABEL[batch.action]}</b> for {batch.kind === 'list' ? 'the list' : 'the sender'}{' '}
        <b>{batch.key}</b> in {batch.account}: <b>{batch.count}</b>{' '}
        {batch.count === 1 ? 'message' : 'messages'}.
      </Text>
      {batch.action === 'trash' ? null : (
        <Text size="sm" c="dimmed">
          Unsubscribe sends one HTTPS request to the sender's own one-click link. No mail is sent.
        </Text>
      )}
      <Table>
        <Table.Tbody>
          {batch.sample.map((message) => (
            <Table.Tr key={message.id}>
              <Table.Td>{mailDay(message.date, now)}</Table.Td>
              <Table.Td>{message.subject || '(no subject)'}</Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
      {rest > 0 ? (
        <Text size="xs" c="dimmed">
          and {rest} more: exactly these messages and no later ones.
        </Text>
      ) : null}
      <BatchStatusAlert batch={batch} />
      <Group justify="flex-end">
        {batch.status === 'proposed' ? (
          <>
            <Button
              variant="default"
              loading={dismiss.isPending}
              disabled={run.isPending}
              onClick={() => dismiss.mutate()}
            >
              Dismiss
            </Button>
            <Button
              color="red"
              loading={run.isPending}
              disabled={dismiss.isPending}
              onClick={() => run.mutate()}
            >
              {ACTION_LABEL[batch.action]} ({batch.count})
            </Button>
          </>
        ) : (
          <Button variant="default" onClick={onClose}>
            Close
          </Button>
        )}
      </Group>
    </Stack>
  )
}

/** A batch's frozen preview, the owner's approval, and what it did. Closing runs nothing. */
export function CleanupBatchModal({ id, onClose }: { id: number | null; onClose: () => void }) {
  const query = useQuery({ ...cleanupQueries.batch(id ?? 0), enabled: id !== null })
  const batch = query.data

  return (
    <Modal
      opened={id !== null}
      onClose={onClose}
      title={batch && batch.status !== 'proposed' ? 'Batch' : 'Preview'}
      size="lg"
      className={HYPERDX_BLOCK_CLASS}
    >
      {batch ? (
        <BatchPreview key={batch.id} batch={batch} onClose={onClose} />
      ) : query.isError ? (
        <Alert color="red" variant="light">
          {query.error.message}
        </Alert>
      ) : (
        <Loader />
      )}
    </Modal>
  )
}
