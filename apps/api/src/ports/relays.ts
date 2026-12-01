import type { z } from 'zod'

/**
 * The three loopback services Argo relays to. A relay owns no data: each port hands back what the
 * upstream answered, and the adapter in `clients/` (or `lib/paper.ts`) is where its failures are told.
 */

/**
 * `fin serve`, the service in front of the encrypted finance vault. Every method answers the
 * relayed `Response`: the service's own status and body (423 locked, 401 wrong key, 429 throttled, 409 sync
 * running), or 503 when it is down, timed out or not configured. `search` is a query string with its `?`
 * or empty; a body is the request text, forwarded verbatim.
 */
export type FinanceService = {
  status(): Promise<Response>
  unlock(body: string): Promise<Response>
  lock(): Promise<Response>
  sync(): Promise<Response>
  syncRuns(search: string): Promise<Response>
  /** `GET /api/<rest>` of the service. */
  read(rest: string, search: string): Promise<Response>
  /** `POST <path>` (it starts with `/api/`). */
  write(path: string, body: string): Promise<Response>
  /** The event stream of `market/stream`: cancelling the answer, or the request's abort, ends the upstream request. */
  stream(request: Request): Promise<Response>
}

/** The modelpick server: read-only, relayed with its own status and body, 503 when it is down. */
export type ModelPick = {
  efficiency(): Promise<Response>
}

export type PaperResult<T> =
  | { kind: 'ok'; data: T }
  /** Exit 1 with `ok:false`: a refusal or failure the CLI explains. `data` is its body when it fits the shape. */
  | { kind: 'refused'; message: string; data: T | null }
  | { kind: 'timeout' }
  /** Output that is not JSON, or JSON that does not fit the shape this API promises. */
  | { kind: 'unparseable' }
  /** An exit code the CLI does not use, or output cut at the cap. */
  | { kind: 'failed'; message: string }
  /** The core is down or `hc` / `paper` cannot be started. */
  | { kind: 'unavailable'; message: string }

export type PaperDirs = { dokumente: string; inbox: string; brain: string; stateDir: string }

export type PaperCall<T> = {
  /** Verb name for the log line, e.g. `docs list`. Never an argument. */
  verb: string
  /** Everything after `paper`. */
  args: readonly string[]
  timeoutSec: number
  schema: z.ZodType<T>
}

/** The `paper` CLI (scanner, inbox, document index, printer): one verb in, its typed JSON or the failure out. */
export type PaperCli = {
  /** Runs one verb and returns its JSON typed by `schema`. */
  run<T>(call: PaperCall<T>): Promise<PaperResult<T>>
  /** A path under paper's state dir (symlinks resolved) that Argo may serve, else null. */
  servable(path: string): Promise<string | null>
  /** A document's extracted text (.md or .txt under the brain or the Dokumente share). */
  brainText(path: string): Promise<PaperResult<string>>
  /** Paper's own directories, null while `paper doctor` cannot be read. */
  dirs(): Promise<PaperDirs | null>
}

export type RelaysPorts = {
  finance: FinanceService
  modelpick: ModelPick
  paper: PaperCli
}
