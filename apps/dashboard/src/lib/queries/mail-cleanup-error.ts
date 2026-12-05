/** A refused or failed cleanup call. Its own module: it reads no browser global, so a test imports it alone. */
/** `status` is what the router reads: a 401 (the bearer) signs the browser out. */
export class CleanupError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = 'CleanupError'
  }
}

export const textOf = (body: unknown, field: 'error' | 'detail'): string | undefined => {
  if (typeof body !== 'object' || body === null) return undefined
  const value = (body as Record<string, unknown>)[field]
  return typeof value === 'string' ? value : undefined
}

export function cleanupFailure(status: number, body: unknown): CleanupError {
  const code = textOf(body, 'error')
  if (code === 'owner_key_required') return new CleanupError(status, 'The owner key was refused.')
  if (code === 'cleanup_unavailable')
    return new CleanupError(status, 'Cleanup is not configured on this server.')
  return new CleanupError(status, textOf(body, 'detail') ?? `The request failed (${status}).`)
}
