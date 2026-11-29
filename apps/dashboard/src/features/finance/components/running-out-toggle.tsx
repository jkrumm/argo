import { Box, Group, Text, UnstyledButton } from '@mantine/core'
import { IconChevronDown, IconChevronRight } from '@tabler/icons-react'
import { RUNNING_OUT_HEADER } from '../lib/depot-nav'
import type { GroupTotals } from '../lib/depot-nav'
import { eurDe, signedEurDe } from '../lib/depot-number'
import classes from './depot-nav.module.css'

/**
 * The header of the running-out group, in the sidebar and on the Board: closed it still says how many holdings it has,
 * what they are worth and what they have gained.
 */
export function RunningOutToggle({
  open,
  count,
  totals,
  controls,
  onToggle,
}: {
  open: boolean
  count: number
  totals: GroupTotals
  /** The id of what the button opens. */
  controls: string
  onToggle: () => void
}) {
  const Chevron = open ? IconChevronDown : IconChevronRight
  const { value_cents: value, gain_cents: gain } = totals
  return (
    <UnstyledButton
      className={classes.collapse}
      aria-expanded={open}
      aria-controls={controls}
      onClick={onToggle}
      data-shot="depot-running-out"
    >
      <Group gap="xs" wrap="nowrap">
        <Chevron size={14} aria-hidden />
        <Text span size="xs" fw={600} c="dimmed" tt="uppercase">
          {RUNNING_OUT_HEADER}
        </Text>
        <Text span size="xs" c="dimmed">
          {count}
        </Text>
      </Group>
      <Box className={classes.figures}>
        <Text span size="xs">
          {value === null ? '—' : eurDe(value)}
        </Text>
        {gain !== null && (
          <Text span size="xs" c={gain >= 0 ? 'green' : 'red'}>
            {signedEurDe(gain)}
          </Text>
        )}
      </Box>
    </UnstyledButton>
  )
}
