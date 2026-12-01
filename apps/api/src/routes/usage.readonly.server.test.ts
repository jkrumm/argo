import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { sql } from 'drizzle-orm'
import { createUsageSource } from '../adapters/usage-source.js'
import type { UsageSource } from '../ports/usage.js'
import { db, runMigrations } from '../test/usage-db.js'

// Argo's database role may only SELECT from the `usage` schema (usage-tracker owns it). Two proofs: the
// port has no method that can write (by type), and every read of the real adapter runs to the end under a role
// that holds nothing but SELECT, while a write under that role is refused (by the role).

const ROLE = 'argo_usage_readonly_probe'
const iso = '2026-01-01T00:00:00.000Z'
const window = { fromIso: iso, toIso: '2026-01-08T00:00:00.000Z' }

beforeAll(async () => {
  await runMigrations()
  await db.execute(sql.raw(`DROP ROLE IF EXISTS ${ROLE}`))
  await db.execute(sql.raw(`CREATE ROLE ${ROLE} NOLOGIN`))
  await db.execute(sql.raw(`GRANT USAGE ON SCHEMA usage TO ${ROLE}`))
  await db.execute(sql.raw(`GRANT SELECT ON ALL TABLES IN SCHEMA usage TO ${ROLE}`))
})

afterAll(async () => {
  await db.execute(sql.raw(`DROP OWNED BY ${ROLE}`))
  await db.execute(sql.raw(`DROP ROLE IF EXISTS ${ROLE}`))
})

/** Runs `work` on a transaction that has dropped to the SELECT-only role. */
async function asReadOnly<T>(
  work: (tx: Parameters<typeof createUsageSource>[0]) => Promise<T>,
): Promise<T> {
  let result!: T
  await db
    .transaction(async (tx) => {
      await tx.execute(sql.raw(`SET LOCAL ROLE ${ROLE}`))
      result = await work(tx as unknown as Parameters<typeof createUsageSource>[0])
      throw new RollBack()
    })
    .catch((error: unknown) => {
      if (!(error instanceof RollBack)) throw error
    })
  return result
}
class RollBack extends Error {}

/** One call per method of the port, so a new method cannot dodge the role check. */
const calls: { [M in keyof UsageSource]: (source: UsageSource) => Promise<unknown> } = {
  summary: (s) => s.summary(),
  timeseries: (s) =>
    s.timeseries({ ...window, grain: 'day', metric: 'cost', groupBy: 'source', filters: {} }),
  quotaSeries: (s) => s.quotaSeries({ fromIso: iso, accounts: ['me'], bucketMinutes: 15 }),
  latestQuota: (s) => s.latestQuota(undefined),
  pickSummary: (s) => s.pickSummary({ fromIso: iso, bucketHours: 1, groupBy: 'picked' }),
  picks: (s) => s.picks(iso),
  quotaWindows: (s) => s.quotaWindows(iso),
  latestPortalDay: (s) => s.latestPortalDay('personal'),
  earliestPortalDay: (s) => s.earliestPortalDay('personal'),
  portalCells: (s) => s.portalCells('personal', '2025-12-01'),
  portalReconcile: (s) =>
    s.portalReconcile({ iuKey: 'personal', from: '2025-12-01', today: '2026-01-01' }),
  tableReadable: (s) => s.tableReadable('gateway_picks'),
  creditCycles: (s) => s.creditCycles(),
  meteredSpend: (s) => s.meteredSpend('me', new Date(iso), new Date(window.toIso)),
  reportedSpend: (s) => s.reportedSpend('me', '2026-01-01'),
  gatewayCutover: (s) => s.gatewayCutover(),
  creditDemand: (s) =>
    s.creditDemand({ now: new Date(window.toIso), windowMs: 7 * 86_400_000, picksReadable: true }),
  claudeOnIuUsd: (s) => s.claudeOnIuUsd(true),
  gatewayPicks: (s) => s.gatewayPicks(window),
  gatewayIuRows: (s) => s.gatewayIuRows({ ...window, picksReadable: true }),
  gatewayCache: (s) => s.gatewayCache(window),
  gatewayRouteFallbackMeasured: (s) => s.gatewayRouteFallbackMeasured(),
  gatewayLastRequest: (s) => s.gatewayLastRequest(),
  demandRows: (s) =>
    s.demandRows({ ...window, by: 'workflow', purposes: ['prod'], payers: ['iu-api'] }),
  demandRuns: (s) => s.demandRuns({ ...window, by: 'workflow', keys: ['x'] }),
  splitCells: (s) =>
    s.splitCells({
      fromIso: iso,
      currentFromIso: iso,
      toIso: window.toIso,
      by: 'project',
      filters: {},
    }),
  rhythmCells: (s) => s.rhythmCells({ ...window, tz: 'UTC', metric: 'cost', filters: {} }),
  flowRows: (s) => s.flowRows({ ...window, filters: {} }),
}

describe('the usage port is read-only', () => {
  it('has no method that takes a statement or writes', () => {
    const source = createUsageSource(db)
    // @ts-expect-error the port exposes reads only: there is no way to hand it a statement
    void source.execute
    // @ts-expect-error nor to insert a record
    void source.insert
    expect(Object.keys(calls).toSorted()).toEqual(Object.keys(source).toSorted())
  })

  it('answers every read under a role that holds nothing but SELECT', async () => {
    const outcomes = await asReadOnly(async (tx) => {
      const source = createUsageSource(tx)
      const settled: Record<string, string> = {}
      for (const [name, call] of Object.entries(calls)) {
        // One failed statement aborts the transaction, so a refusal would fail the calls after it too.
        await call(source)
        settled[name] = 'ok'
      }
      return settled
    })
    expect(Object.keys(outcomes).toSorted()).toEqual(Object.keys(calls).toSorted())
  })

  it('refuses a write under that role', async () => {
    // drizzle wraps the driver's error: the refusal is on the cause.
    const refusal = async (statement: ReturnType<typeof sql>) => {
      const error = await asReadOnly((tx) => tx.execute(statement)).catch((e: unknown) => e)
      return error instanceof Error ? `${error.message} ${String(error.cause)}` : 'no error'
    }
    expect(await refusal(sql`DELETE FROM usage.records`)).toMatch(/permission denied/)
    expect(await refusal(sql`INSERT INTO usage.quota_samples DEFAULT VALUES`)).toMatch(
      /permission denied/,
    )
  })
})
