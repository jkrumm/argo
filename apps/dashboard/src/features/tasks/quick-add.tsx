import { Button, Card, Group, TextInput } from '@mantine/core'
import { IconPlus } from '@tabler/icons-react'
import { fieldKey, inputProps, useBasaltForm } from 'basalt-ui/forms'
import { z } from 'zod'
import { useCreateTask } from './mutations'
import { dayKeyOf } from './model'
import { useNow } from '../../lib/use-now'
import classes from './tasks.module.css'

const QuickAddSchema = z.object({
  title: z.string().trim().min(1, 'Name the task'),
  dueDate: z.string().regex(/^$|^\d{4}-\d{2}-\d{2}$/, 'Pick a date'),
})

/** A task into the TickTick inbox, due today unless the date is changed or cleared. */
export function QuickAdd() {
  const create = useCreateTask()
  const now = useNow()
  const form = useBasaltForm({
    initialValues: { title: '', dueDate: dayKeyOf(now) },
    schema: QuickAddSchema,
  })

  return (
    <Card>
      <form
        onSubmit={form.onSubmit(({ title, dueDate }) =>
          create.mutate(
            { title: title.trim(), ...(dueDate ? { dueDate } : {}) },
            // The date stays for the next task; a failed add keeps the typed title.
            { onSuccess: () => form.setFieldValue('title', '') },
          ),
        )}
      >
        <Group gap="sm" align="flex-start">
          <TextInput
            className={classes.quickTitle}
            aria-label="New task"
            placeholder="New task in the inbox"
            autoComplete="off"
            key={fieldKey(form, 'title')}
            {...inputProps(form, 'title')}
          />
          <TextInput
            type="date"
            aria-label="Due date"
            key={fieldKey(form, 'dueDate')}
            {...inputProps(form, 'dueDate')}
          />
          <Button type="submit" leftSection={<IconPlus size={16} />} loading={create.isPending}>
            Add
          </Button>
        </Group>
      </form>
    </Card>
  )
}
