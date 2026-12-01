import { Elysia } from 'elysia'
import { z } from 'zod'
import * as tickTickCases from '../app/ticktick.js'
import type { TickTickFailure } from '../app/ticktick.js'
import type { AppDeps } from '../ports/deps.js'

const TaskSchema = z.object({
  id: z.string().optional(),
  projectId: z.string().optional(),
  title: z.string().optional(),
  content: z.string().optional(),
  desc: z.string().optional(),
  dueDate: z.string().describe('YYYY-MM-DD').optional(),
  dueAt: z
    .string()
    .describe('ISO instant of the due time; only on a task that is not all-day')
    .optional(),
  startDate: z.string().describe('YYYY-MM-DD').optional(),
  priority: z.number().describe('0=none 1=low 3=medium 5=high').optional(),
  status: z.number().describe('0=active 2=completed').optional(),
  isAllDay: z.union([z.string(), z.boolean()]).optional(),
  completedTime: z.string().optional(),
  timeZone: z.string().optional(),
  sortOrder: z.number().optional(),
})

const ProjectSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  color: z.string().nullable().optional(),
  closed: z.boolean().nullable().optional(),
  viewMode: z.string().nullable().optional(),
  permission: z.string().nullable().optional(),
  kind: z.string().nullable().optional(),
})

/** What the write routes answer when `upstreamError` speaks: TickTick's own text, not Argo's. */
const UpstreamErrorSchema = z
  .string()
  .describe(
    "TickTick refused the call: its own body. 502 is Argo's answer for TickTick's 401 / 403 or no status; any other TickTick status passes through unchanged.",
  )

/** TickTick's own status and text, as the write routes answer them. */
const failureResponse = ({ status, body }: TickTickFailure) => new Response(body, { status })

export function createTicktickRoutes({ ticktick }: Pick<AppDeps, 'ticktick'>) {
  return (
    new Elysia({ prefix: '/ticktick' })
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .get('/projects', () => tickTickCases.listProjects(ticktick) as any, {
        response: z.object({ data: z.array(ProjectSchema) }),
        detail: {
          tags: ['Productivity'],
          summary: 'List TickTick projects',
          description:
            'Returns all TickTick projects (lists) visible to the authenticated TickTick account. Use the project.id values returned here to drill into tasks via GET /ticktick/projects/{projectId}/data. The inbox is not listed: read it with the id `inbox`.',
          security: [{ BearerAuth: [] }],
        },
      })
      .get(
        '/projects/:projectId/data',
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        async ({ params }): Promise<any> =>
          tickTickCases.getProjectData(ticktick, params.projectId),
        {
          params: z.object({ projectId: z.string() }),
          response: z.object({
            data: z.object({
              tasks: z.array(TaskSchema),
              columns: z
                .array(z.object({ id: z.string().optional(), name: z.string().optional() }))
                .optional(),
            }),
          }),
          detail: {
            tags: ['Productivity'],
            summary: 'Get a TickTick project with its tasks',
            description:
              'Returns the project metadata plus its open tasks and (for kanban projects) columns; `inbox` is accepted as the id. Task dueDate and startDate are normalised from TickTick ISO timestamps to the YYYY-MM-DD calendar day in the task’s own time zone; a task due at a clock time also carries dueAt.',
            security: [{ BearerAuth: [] }],
          },
        },
      )
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .post(
        '/tasks',
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        async ({ body }): Promise<any> => {
          const outcome = await tickTickCases.createTask(ticktick, body)
          return outcome.ok ? outcome.value : failureResponse(outcome.failure)
        },
        {
          body: z
            .object({
              title: z.string(),
              projectId: z.string().optional(),
              dueDate: z
                .string()
                .describe(
                  'YYYY-MM-DD only. Server converts to the correct midnight timestamp for the TickTick account timezone.',
                )
                .optional(),
              priority: z.number().describe('0=none, 1=low, 3=medium, 5=high').optional(),
              content: z.string().optional(),
              startDate: z.string().optional(),
              isAllDay: z.boolean().optional(),
            })
            .passthrough(),
          response: { 200: z.object({ data: TaskSchema }), 502: UpstreamErrorSchema },
          detail: {
            tags: ['Productivity'],
            summary: 'Create a TickTick task',
            description:
              'Creates a task. `dueDate` accepts YYYY-MM-DD only — the server converts to UTC midnight ISO with `isAllDay: true, timeZone: "UTC"` so the date stays correct regardless of TickTick account timezone. Priority: 0=none, 1=low, 3=medium, 5=high. To set the project, pass `projectId` (default = TickTick inbox).',
            security: [{ BearerAuth: [] }],
          },
        },
      )
      .post(
        '/tasks/:taskId',
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        async ({ params, body }): Promise<any> => {
          const outcome = await tickTickCases.updateTask(ticktick, params.taskId, body)
          return outcome.ok ? outcome.value : failureResponse(outcome.failure)
        },
        {
          params: z.object({ taskId: z.string() }),
          body: z
            .object({
              title: z.string().optional(),
              projectId: z.string().optional(),
              dueDate: z.string().describe('YYYY-MM-DD only').optional(),
              priority: z.number().describe('0=none, 1=low, 3=medium, 5=high').optional(),
              content: z.string().optional(),
              status: z.number().describe('0=active, 2=completed').optional(),
            })
            .passthrough(),
          response: { 200: TaskSchema, 502: UpstreamErrorSchema },
          detail: {
            tags: ['Productivity'],
            summary: 'Update a TickTick task',
            description:
              "Partial update of an existing task. POST (not PATCH) because that is what TickTick's API expects. Date handling is identical to task creation — pass dueDate as YYYY-MM-DD. Set `status: 2` to mark completed, `status: 0` to reopen. A TickTick error answers with its status and body (its 401 / 403 as 502).",
            security: [{ BearerAuth: [] }],
          },
        },
      )
      .post(
        '/projects/:projectId/tasks/:taskId/complete',
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        async ({ params }): Promise<any> => {
          const outcome = await tickTickCases.completeTask(ticktick, params)
          return outcome.ok ? outcome.value : failureResponse(outcome.failure)
        },
        {
          params: z.object({ projectId: z.string(), taskId: z.string() }),
          response: { 200: z.object({ data: z.unknown() }), 502: UpstreamErrorSchema },
          detail: {
            tags: ['Productivity'],
            summary: 'Mark a TickTick task complete',
            description:
              'Calls the TickTick "complete" endpoint, which is semantically equivalent to setting status=2 but does not require sending the full task body. Both `projectId` and `taskId` are required by the upstream API. A TickTick error answers with its status and body (its 401 / 403 as 502).',
            security: [{ BearerAuth: [] }],
          },
        },
      )
      .delete(
        '/projects/:projectId/tasks/:taskId',
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        async ({ params }): Promise<any> => {
          const outcome = await tickTickCases.deleteTask(ticktick, params)
          return outcome.ok ? outcome.value : failureResponse(outcome.failure)
        },
        {
          params: z.object({ projectId: z.string(), taskId: z.string() }),
          response: { 200: z.object({ data: z.unknown() }), 502: UpstreamErrorSchema },
          detail: {
            tags: ['Productivity'],
            summary: 'Delete a TickTick task',
            description:
              'Permanently deletes a task. Both `projectId` and `taskId` are required by the upstream API. There is no soft-delete or trash — once deleted, the task is gone.',
            security: [{ BearerAuth: [] }],
          },
        },
      )
  )
}
