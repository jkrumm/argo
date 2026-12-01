import type { TickTick, TickTickAnswer } from '../ports/productivity.js'

/** TickTick refused the call: the status Argo answers with and TickTick's own text. */
export type TickTickFailure = { status: number; body: string }

export type TickTickOutcome =
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; failure: TickTickFailure }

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
function upstreamError(status: number | undefined, body: string): TickTickFailure {
  const mapped = !status || status === 401 || status === 403 ? 502 : status
  return { status: mapped, body: body || 'TickTick request failed' }
}

function sdkFailure(result: TickTickAnswer): TickTickFailure | null {
  const { response, error } = result
  if (response?.ok) return null
  const body = typeof error === 'string' ? error : JSON.stringify(error ?? null)
  return upstreamError(response?.status, body)
}

const succeeded = (value: Record<string, unknown>): TickTickOutcome => ({ ok: true, value })
const failed = (failure: TickTickFailure): TickTickOutcome => ({ ok: false, failure })

export const listProjects = (ticktick: TickTick) => ticktick.getProjects()

export async function getProjectData(ticktick: TickTick, projectId: string) {
  return normalizeSdkResponse(await ticktick.getProjectData(projectId))
}

/** A `dueDate` that is not YYYY-MM-DD throws, as before the move. */
export async function createTask(
  ticktick: TickTick,
  body: Record<string, unknown>,
): Promise<TickTickOutcome> {
  const result = await ticktick.createTask(normalizeDueDate(body))
  const failure = sdkFailure(result)
  return failure ? failed(failure) : succeeded(normalizeSdkResponse(result))
}

export async function updateTask(
  ticktick: TickTick,
  taskId: string,
  body: Record<string, unknown>,
): Promise<TickTickOutcome> {
  const res = await ticktick.updateTask(taskId, normalizeDueDate(body))
  if (!res.ok) return failed(upstreamError(res.status, await res.text()))
  return succeeded(normalizeTaskDates((await res.json()) as Record<string, unknown>))
}

export async function completeTask(
  ticktick: TickTick,
  ids: { projectId: string; taskId: string },
): Promise<TickTickOutcome> {
  const result = await ticktick.completeTask(ids.projectId, ids.taskId)
  const failure = sdkFailure(result)
  return failure ? failed(failure) : succeeded({ data: result.data ?? {} })
}

export async function deleteTask(
  ticktick: TickTick,
  ids: { projectId: string; taskId: string },
): Promise<TickTickOutcome> {
  const result = await ticktick.deleteTask(ids.projectId, ids.taskId)
  const failure = sdkFailure(result)
  return failure ? failed(failure) : succeeded({ data: result.data ?? {} })
}
