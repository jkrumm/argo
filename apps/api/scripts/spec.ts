/**
 * The committed OpenAPI spec, `apps/api/openapi.json`. `make spec` rewrites it; src/openapi.spec.test.ts
 * (part of `make check`) compares it by bytes, so a route, schema, tag or description cannot change unseen.
 * Built in process: no port, no database query, no upstream call.
 *
 *   bun run scripts/spec.ts            rewrite openapi.json
 *   bun run scripts/spec.ts --check    exit 1 when openapi.json differs
 *   bun run scripts/spec.ts --print    write the spec to stdout
 */
import { join } from 'node:path'
import { createApp } from '../src/app.js'
import { fakeDeps } from '../src/ports/fakes.js'
import { GONE_ROUTES } from '../src/routes/gone.js'

export const SPEC_PATH = join(import.meta.dir, '..', 'openapi.json')

/** Routes that need no response schema, each with its reason. Mirrored in apps/api/AGENTS.md. */
export const EXEMPT: Readonly<Record<string, string>> = {
  'GET /openapi': 'the Scalar UI, an HTML page of the openapi plugin',
  'GET /openapi/json': 'the spec itself, served by the openapi plugin',
  'GET /astro/tiles/lp/:year/:z/:x/:y': 'a PNG tile',
  'GET /finance/status': 'relay of fin serve: its own status and body',
  'POST /finance/unlock': 'relay of fin serve: its own status and body',
  'POST /finance/lock': 'relay of fin serve: its own status and body',
  'POST /finance/sync': 'relay of fin serve: its own status and body',
  'GET /finance/sync-runs': 'relay of fin serve: its own status and body',
  'GET /finance/api/*': 'relay of fin serve: its own status and body',
  'POST /finance/api/*': 'relay of fin serve: its own status and body',
  'GET /finance/api/market/stream': 'server-sent events',
  'GET /mail/cleanup/*': 'the owner’s relay of the mail core’s cleanup API, hidden',
  'POST /mail/cleanup/*': 'the owner’s relay of the mail core’s cleanup API, hidden',
  'PATCH /mail/cleanup/*': 'the owner’s relay of the mail core’s cleanup API, hidden',
  'DELETE /mail/cleanup/*': 'the owner’s relay of the mail core’s cleanup API, hidden',
  'GET /models/efficiency': 'relay of modelpick: its own status and body',
  'GET /paper/scan/pages/:part/:page': 'a page image of the pending scan',
  'GET /paper/inbox/:name/pdf': 'a file of the paper state dir',
  'GET /paper/inbox/:name/thumb': 'a thumbnail image',
  'GET /paper/docs/:id/pdf': 'a file of the paper state dir',
  'GET /paper/docs/:id/text': 'the extracted text, plain text',
}

/** The 410 routes, hidden from OpenAPI by design. */
const GONE = new Set(GONE_ROUTES.map(([method, path]) => `${method} ${path}`))

/** Statuses that never carry a body. */
const BODILESS = new Set(['204', '304'])

type Media = { schema?: Record<string, unknown> }
type Operation = { responses?: Record<string, { content?: Record<string, Media> }> }
export type Spec = { paths: Record<string, Record<string, Operation>> }
export type RouteEntry = { method: string; path: string }

/** True when a response says anything about its body: `{}` (z.unknown) does not. */
const describesBody = (content: Record<string, Media> | undefined) =>
  Object.values(content ?? {}).some((media) =>
    Object.keys(media.schema ?? {}).some((key) => key !== '$schema' && key !== 'description'),
  )

/**
 * Every registered route is a 410, exempt, or in the spec with a success status and a schema for each
 * status it lists. Returns one line per breach, including an exempt entry no route answers.
 */
export function schemaGaps(
  routes: readonly RouteEntry[],
  spec: Spec,
  exempt: Readonly<Record<string, string>> = EXEMPT,
): string[] {
  const gaps: string[] = []
  const registered = new Set<string>()
  for (const { method, path } of routes) {
    if (method === 'OPTIONS') continue
    const key = `${method} ${path}`
    registered.add(key)
    if (Object.hasOwn(exempt, key) || GONE.has(key)) continue
    const specPath = path.replace(/:([^/]+)/g, '{$1}')
    const operation = spec.paths[specPath]?.[method.toLowerCase()]
    if (!operation) {
      gaps.push(`${key}: not in the spec`)
      continue
    }
    const responses = Object.entries(operation.responses ?? {})
    if (!responses.some(([status]) => status.startsWith('2'))) {
      gaps.push(`${key}: no success response`)
    }
    for (const [status, response] of responses) {
      if (BODILESS.has(status) || describesBody(response.content)) continue
      gaps.push(`${key}: ${status} has no schema`)
    }
  }
  for (const key of Object.keys(exempt)) {
    if (!registered.has(key)) gaps.push(`${key}: exempt, but no route answers it`)
  }
  return gaps
}

/** Object keys sorted at every depth; array order carries meaning and stays. */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value)
      .toSorted(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, child]) => [key, sortKeys(child)]),
  )
}

/** The bytes openapi.json holds: a fresh app's `/openapi/json`, stable key order, trailing newline. */
export async function buildSpec(): Promise<string> {
  const response = await createApp(fakeDeps()).handle(new Request('http://localhost/openapi/json'))
  if (!response.ok) throw new Error(`GET /openapi/json answered ${response.status}`)
  return `${JSON.stringify(sortKeys(await response.json()), null, 2)}\n`
}

/** Null when the two are byte-identical, else where they part. */
export function specDifference(committed: string, built: string): string | null {
  if (committed === built) return null
  const before = committed.split('\n')
  const after = built.split('\n')
  const line = after.findIndex((text, index) => text !== before[index])
  const at = line === -1 ? after.length : line
  return [
    `apps/api/openapi.json differs from the built spec at line ${at + 1}:`,
    `  committed: ${(before[at] ?? '<end of file>').trim().slice(0, 160)}`,
    `  built:     ${(after[at] ?? '<end of file>').trim().slice(0, 160)}`,
    'Run `make spec`, read the diff and commit it.',
  ].join('\n')
}

async function main(argument: string | undefined): Promise<number> {
  const built = await buildSpec()
  if (argument === '--print') {
    await Bun.write(Bun.stdout, built)
    return 0
  }
  if (argument === '--check') {
    const difference = specDifference(await Bun.file(SPEC_PATH).text(), built)
    // oxlint-disable-next-line eslint/no-console -- CLI output is the interface
    if (difference) console.error(difference)
    return difference ? 1 : 0
  }
  if (argument) {
    // oxlint-disable-next-line eslint/no-console -- CLI output is the interface
    console.error(`unknown argument: ${argument}`)
    return 2
  }
  await Bun.write(SPEC_PATH, built)
  return 0
}

if (import.meta.main) process.exit(await main(process.argv[2]))
