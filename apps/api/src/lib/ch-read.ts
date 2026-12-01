import type { Logger } from '../ports/deps.js'

/** The read's result, or null (logged) when ClickHouse is unconfigured, unreachable or errored. */
export async function readOrNull<T>(
  log: Logger,
  scope: 'line' | 'machines',
  endpoint: string,
  read: () => Promise<T>,
): Promise<T | null> {
  try {
    return await read()
  } catch (error) {
    log.warn(`${scope}: read failed`, {
      endpoint,
      'error.message': error instanceof Error ? error.message : 'unknown',
    })
    return null
  }
}
