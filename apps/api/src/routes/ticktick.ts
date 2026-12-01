import { Elysia } from 'elysia'
import { z } from 'zod'
import { ticktickOps } from '../clients/ticktick'

// ─── Inbound: accept YYYY-MM-DD, convert to UTC midnight ISO for TickTick ───

// Convert YYYY-MM-DD to UTC midnight ISO string with timeZone: UTC.
// TickTick treats the task as timezone-agnostic — the date is always correct
// regardless of account timezone or where the user is physically located.
function normalizeDueDate(body: Record<string, unknown>): Record<string, unknown> {
  const { dueDate } = body
  if (!dueDate || typeof dueDate !== 'string') return body
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
    throw new Error(`dueDate must be YYYY-MM-DD, got: ${dueDate}`)
  }
  const iso = `${dueDate}T00:00:00+0000`
  return { ...body, dueDate: iso, startDate: iso, isAllDay: true, timeZone: 'UTC' }
}

// ─── Outbound: extract plain YYYY-MM-DD from TickTick's ISO date string ──────

// TickTick answers an instant in UTC plus the task's own `timeZone`: an all-day task of
// 1 December in Europe/Berlin arrives as `2026-11-30T23:00:00.000+0000`, so the calendar day
// is the instant read in that zone, never the first ten characters. A task without a (valid)
// zone keeps the date portion as is. Idempotent: YYYY-MM-DD input passes through unchanged.
function fromTickTickISO(iso: string, timeZone: unknown): string {
  const instant = Date.parse(iso)
  if (iso.length <= 10 || Number.isNaN(instant) || typeof timeZone !== 'string' || !timeZone) {
    return iso.slice(0, 10)
  }
  try {
    // en-CA formats a date as YYYY-MM-DD.
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(instant)
  } catch {
    // An unknown zone name throws a RangeError.
    return iso.slice(0, 10)
  }
}

/** The instant of a task due at a clock time; an all-day task has none. */
function dueInstant(task: Record<string, unknown>): string | undefined {
  const { dueDate, isAllDay } = task
  if (isAllDay !== false || typeof dueDate !== 'string' || dueDate.length <= 10) return undefined
  const instant = Date.parse(dueDate)
  return Number.isNaN(instant) ? undefined : new Date(instant).toISOString()
}

function normalizeTaskDates(task: Record<string, unknown>): Record<string, unknown> {
  const result = { ...task }
  const dueAt = dueInstant(task)
  if (dueAt) result['dueAt'] = dueAt
  if (typeof result['dueDate'] === 'string' && result['dueDate']) {
    result['dueDate'] = fromTickTickISO(result['dueDate'], task['timeZone'])
  }
  if (typeof result['startDate'] === 'string' && result['startDate']) {
    result['startDate'] = fromTickTickISO(result['startDate'], task['timeZone'])
  }
  return result
}

// Normalize SDK response { data: T } where T is a task or project data with tasks array.
function normalizeSdkResponse(sdkResult: Record<string, unknown>): Record<string, unknown> {
  const data = sdkResult['data']
  if (!data || typeof data !== 'object') return sdkResult
  const d = data as Record<string, unknown>
  if (Array.isArray(d['tasks'])) {
    return {
      ...sdkResult,
      data: {
        ...d,
        tasks: d['tasks'].map((t) => normalizeTaskDates(t as Record<string, unknown>)),
      },
    }
  }
  if (typeof d['id'] === 'string') {
    return { ...sdkResult, data: normalizeTaskDates(d) }
  }
  return sdkResult
}

// A failed upstream call answers with TickTick's status and body, never a 200: a caller that
// completed a task optimistically has to learn that it did not happen. TickTick's 401 / 403 is
// Argo's own key, not the caller's bearer, so it is a 502: the dashboard signs out on a 401.
function upstreamError(status: number | undefined, body: string): Response {
  const mapped = !status || status === 401 || status === 403 ? 502 : status
  return new Response(body || 'TickTick request failed', { status: mapped })
}

type SdkResult = { data?: unknown; error?: unknown; response?: Response | undefined }

function sdkFailure(result: unknown): Response | null {
  const { response, error } = result as SdkResult
  if (response?.ok) return null
  const body = typeof error === 'string' ? error : JSON.stringify(error ?? null)
  return upstreamError(response?.status, body)
}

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

export function createTicktickRoutes({ ops = ticktickOps }: { ops?: typeof ticktickOps } = {}) {
  return (
    new Elysia({ prefix: '/ticktick' })
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .get('/projects', () => ops.getProjects() as any, {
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
        async ({ params }) =>
          normalizeSdkResponse(
            (await ops.getProjectData(params.projectId)) as Record<string, unknown>,
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
          ) as any,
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
          const result = await ops.createTask(normalizeDueDate(body as Record<string, unknown>))
          return sdkFailure(result) ?? normalizeSdkResponse(result as Record<string, unknown>)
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
          const res = await ops.updateTask(
            params.taskId,
            normalizeDueDate(body as Record<string, unknown>),
          )
          if (!res.ok) return upstreamError(res.status, await res.text())
          return normalizeTaskDates((await res.json()) as Record<string, unknown>)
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
          const result = await ops.completeTask(params.projectId, params.taskId)
          return sdkFailure(result) ?? { data: (result as SdkResult).data ?? {} }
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
          const result = await ops.deleteTask(params.projectId, params.taskId)
          return sdkFailure(result) ?? { data: (result as SdkResult).data ?? {} }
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

export const ticktickRoutes = createTicktickRoutes()
