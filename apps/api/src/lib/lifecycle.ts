type Logger = {
  info(message: string): void
  warn(message: string): void
  error(message: string, err?: unknown): void
}

/** The plist's ExitTimeOut is 30 s (deploy/*.plist.template): launchd kills the process after it. */
export const SHUTDOWN_DEADLINE_MS = 25_000
export const DRAIN_TIMEOUT_MS = 10_000
export const FLUSH_TIMEOUT_MS = 6_000
export const POOL_CLOSE_TIMEOUT_MS = 5_000

/** Resolves false when the work is still running after `ms`; rejects when the work does. */
async function settlesWithin(work: unknown, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), ms)
  })
  try {
    return await Promise.race([Promise.resolve(work).then(() => true), expired])
  } finally {
    clearTimeout(timer)
  }
}

/** One bounded step: a failing or hanging step is logged and never stops the ones after it. */
async function step(name: string, work: () => unknown, ms: number, log: Logger): Promise<boolean> {
  try {
    const done = await settlesWithin(work(), ms)
    if (!done) log.warn(`${name} still running after ${ms} ms`)
    return done
  } catch (err) {
    log.error(`${name} failed`, err)
    return false
  }
}

export interface ShutdownDeps {
  /** `stop()` stops accepting at once and resolves when the open requests have ended; `stop(true)` cuts them. */
  server: { stop(closeActiveConnections?: boolean): unknown }
  stopCrons: () => void
  stopUptimeKuma: () => unknown
  flushTelemetry: () => unknown
  closeDatabase: () => unknown
  exit: (code: number) => void
  log: Logger
  deadlineMs?: number
  drainTimeoutMs?: number
}

/** The drain on SIGTERM / SIGINT. A second signal while it runs does nothing. */
export function createShutdown(deps: ShutdownDeps): (signal: string) => Promise<void> {
  const { server, log, exit } = deps
  let running: Promise<void> | undefined

  async function drain(signal: string): Promise<void> {
    const deadline = setTimeout(() => {
      log.error(`shutdown deadline passed, exiting`)
      exit(1)
    }, deps.deadlineMs ?? SHUTDOWN_DEADLINE_MS)
    log.info(`${signal} received, shutting down`)

    // Called first: no new request is accepted while the rest stops.
    const drained = new Promise((resolve) => resolve(server.stop()))
    await step('cron stop', deps.stopCrons, 1_000, log)
    await step('uptime-kuma stop', deps.stopUptimeKuma, 1_000, log)
    const idle = await step(
      'request drain',
      () => drained,
      deps.drainTimeoutMs ?? DRAIN_TIMEOUT_MS,
      log,
    )
    if (!idle) await step('forced server stop', () => server.stop(true), 1_000, log)
    // After the drain, so the spans of the last requests are in the batch.
    await step('telemetry flush', deps.flushTelemetry, FLUSH_TIMEOUT_MS, log)
    await step('database close', deps.closeDatabase, POOL_CLOSE_TIMEOUT_MS, log)

    clearTimeout(deadline)
    exit(0)
  }

  return (signal) => (running ??= drain(signal))
}

export interface BootFailureDeps {
  flushTelemetry: () => unknown
  exit: (code: number) => void
  log: Logger
}

/** A boot that fails ends the process with exit 1, so launchd and `make deploy` see it. */
export async function bootOrExit<T>(
  boot: () => Promise<T>,
  deps: BootFailureDeps,
): Promise<T | undefined> {
  try {
    return await boot()
  } catch (err) {
    deps.log.error('boot failed', err)
    await step('telemetry flush', deps.flushTelemetry, FLUSH_TIMEOUT_MS, deps.log)
    deps.exit(1)
    return undefined
  }
}
