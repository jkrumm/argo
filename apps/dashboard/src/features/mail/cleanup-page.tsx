import { Box, Stack } from '@mantine/core'
import { IconKeyOff } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import { PageBar, PageSummary } from 'basalt-ui'
import { emit } from 'basalt-ui/commands'
import { FilterSet, SelectFilter, ViewTabs } from 'basalt-ui/controls'
import { useState } from 'react'
import { useAuthStore } from '../../lib/auth'
import { HYPERDX_BLOCK_CLASS } from '../../lib/hyperdx-options'
import {
  cleanupQueries,
  deleteRule,
  keepTarget,
  proposeBatch,
  setRuleArchive,
  type BatchAction,
  type ReportRow,
} from '../../lib/queries/mail-cleanup'
import { useField } from '../../lib/use-field'
import { cleanupStore } from '../../lib/window-stores'
import { CleanupBatchModal } from './cleanup-batch-modal'
import { accountOptions, ofAccount, proposalSentence, ranked } from './cleanup-model'
import { CleanupOwnerForm } from './cleanup-owner-form'
import { BatchTable, ReportTable, RuleTable, type TableQuery } from './cleanup-tables'

/** A query as a table reads it, with the rows narrowed to the chosen account. */
function tableQuery<T extends { account: string }>(
  query: UseQueryResult<T[]>,
  account: string,
): TableQuery<T> {
  return {
    data: ofAccount(query.data, account),
    isError: query.isError,
    error: query.error,
    fetchStatus: query.fetchStatus,
    refetch: () => void query.refetch(),
  }
}

function CleanupBoard() {
  const queryClient = useQueryClient()
  const clearOwnerKey = useAuthStore((s) => s.clearOwnerKey)
  const [tab] = useField(cleanupStore.field.tab)
  const [kind] = useField(cleanupStore.field.kind)
  const [order] = useField(cleanupStore.field.order)
  const [account] = useField(cleanupStore.field.account)
  const [openBatch, setOpenBatch] = useState<number | null>(null)

  const proposals = useQuery(cleanupQueries.proposals())
  const report = useQuery({ ...cleanupQueries.report(kind, order), enabled: tab === 'senders' })
  const fresh = useQuery({ ...cleanupQueries.newSenders(), enabled: tab === 'new' })
  const results = useQuery({ ...cleanupQueries.results(), enabled: tab === 'results' })
  const rules = useQuery({ ...cleanupQueries.rules(), enabled: tab === 'rules' })

  const senderQuery = tableQuery(report, account)
  const freshQuery = tableQuery(fresh, account)

  const shownRows = {
    senders: report.data,
    new: fresh.data,
    proposals: proposals.data,
    results: results.data,
    rules: rules.data,
  }[tab]

  const refresh = () => queryClient.invalidateQueries({ queryKey: cleanupQueries.all() })
  const onError = (error: Error) => emit('mail:error', { message: error.message })
  const propose = useMutation({
    mutationFn: proposeBatch,
    onSuccess: (batch) => {
      queryClient.setQueryData(cleanupQueries.batch(batch.id).queryKey, batch)
      setOpenBatch(batch.id)
    },
    onError,
    onSettled: refresh,
  })
  const keep = useMutation({ mutationFn: keepTarget, onError, onSettled: refresh })
  const archive = useMutation({ mutationFn: setRuleArchive, onError, onSettled: refresh })
  const remove = useMutation({ mutationFn: deleteRule, onError, onSettled: refresh })

  const onPropose = (row: ReportRow, action: BatchAction) =>
    propose.mutate({ account: row.account, kind: row.kind, key: row.key, action })
  const onKeep = (row: ReportRow) =>
    keep.mutate({ account: row.account, kind: row.kind, key: row.key })
  const busy = propose.isPending || keep.isPending
  const open = proposals.data?.length

  return (
    <>
      <PageBar
        tabs={
          <ViewTabs
            field={cleanupStore.field.tab}
            label="Cleanup view"
            options={[
              // Short: on a phone these collapse into a select that cuts a longer label off.
              { value: 'senders', label: 'By volume' },
              { value: 'new', label: 'New this week' },
              { value: 'proposals', label: open ? `Proposals ${open}` : 'Proposals' },
              { value: 'results', label: 'Results' },
              { value: 'rules', label: 'Rules' },
            ]}
          />
        }
        filters={
          <FilterSet>
            {tab === 'senders' ? (
              <SelectFilter field={cleanupStore.field.kind} label="Group by" />
            ) : null}
            {tab === 'senders' ? (
              <SelectFilter field={cleanupStore.field.order} label="Rank by" />
            ) : null}
            <SelectFilter
              field={cleanupStore.field.account}
              label="Account"
              options={accountOptions(shownRows ?? [], account)}
              clearable
            />
          </FilterSet>
        }
        filtersEnd={[
          {
            key: 'forget-owner-key',
            label: 'Forget owner key',
            icon: <IconKeyOff size={16} />,
            onClick: () => {
              clearOwnerKey()
              queryClient.removeQueries({ queryKey: cleanupQueries.all() })
            },
          },
        ]}
      />
      <Box className={HYPERDX_BLOCK_CLASS}>
        <Stack gap="md">
          {proposals.isPending ? (
            <PageSummary loading />
          ) : (
            <PageSummary
              sentence={
                open === undefined ? 'The mail core could not be read.' : proposalSentence(open)
              }
              facts={[
                'every action shows its messages first',
                'Trash moves to the provider’s Trash, nothing is deleted',
              ]}
            />
          )}
          {tab === 'senders' || tab === 'new' ? (
            <ReportTable
              title={tab === 'new' ? 'New list-like senders, last 7 days' : 'By volume'}
              query={
                tab === 'new'
                  ? { ...freshQuery, data: ranked(freshQuery.data, 'last') }
                  : { ...senderQuery, data: ranked(senderQuery.data, order) }
              }
              empty={
                tab === 'new'
                  ? 'No new list-like senders in the last 7 days.'
                  : 'Nothing to clean up here.'
              }
              busy={busy}
              onPropose={onPropose}
              onKeep={onKeep}
            />
          ) : null}
          {tab === 'proposals' || tab === 'results' ? (
            <BatchTable
              title={tab === 'results' ? 'Batch results' : 'Open proposals'}
              query={tableQuery(tab === 'results' ? results : proposals, account)}
              results={tab === 'results'}
              empty={tab === 'results' ? 'No batch has run yet.' : 'No open proposals.'}
              onOpen={setOpenBatch}
            />
          ) : null}
          {tab === 'rules' ? (
            <RuleTable
              query={tableQuery(rules, account)}
              busy={archive.isPending || remove.isPending}
              onArchive={(rule, on) => archive.mutate({ id: rule.id, archive: on })}
              onRemove={(rule) => remove.mutate(rule.id)}
            />
          ) : null}
        </Stack>
      </Box>
      <CleanupBatchModal
        id={openBatch}
        onClose={() => {
          setOpenBatch(null)
          void refresh()
        }}
      />
    </>
  )
}

/**
 * Mail cleanup: the owner's approval door to the mail core. Senders and lists by volume, a proposed batch with its
 * frozen preview, the owner's execute, and what each batch did (`docs/api/mail.md` §Cleanup).
 */
export function CleanupPage() {
  const ownerKey = useAuthStore((s) => s.ownerKey)
  return ownerKey ? <CleanupBoard /> : <CleanupOwnerForm />
}
