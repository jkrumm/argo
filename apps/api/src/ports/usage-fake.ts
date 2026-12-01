import type { UsageSource } from './usage.js'

/**
 * Answers every read of the `usage` schema with nothing (every table readable); a test overrides the
 * methods it exercises with the rows it wants. It has no write method to override: the port has none.
 */
export function fakeUsageSource(overrides: Partial<UsageSource> = {}): UsageSource {
  return {
    summary: async () => ({ total: 0, bySource: [], maxTs: null }),
    timeseries: async () => [],
    quotaSeries: async () => ({ points: [], resets: [] }),
    latestQuota: async () => [],
    pickSummary: async () => ({ counts: [], series: [] }),
    picks: async () => [],
    quotaWindows: async () => [],
    latestPortalDay: async () => null,
    earliestPortalDay: async () => null,
    portalCells: async () => [],
    portalReconcile: async () => ({
      portalDays: [],
      portalModels: [],
      trackedDays: [],
      trackedModels: [],
      unpricedRows: 0,
    }),
    tableReadable: async () => true,
    creditCycles: async () => [],
    meteredSpend: async () => [],
    reportedSpend: async () => ({ days: [], refreshedAt: null }),
    gatewayCutover: async () => null,
    creditDemand: async () => ({ productionUsd: 0, evalUsd: 0 }),
    claudeOnIuUsd: async () => 0,
    gatewayPicks: async () => [],
    gatewayIuRows: async () => [],
    gatewayCache: async () => [],
    gatewayRouteFallbackMeasured: async () => false,
    gatewayLastRequest: async () => null,
    demandRows: async () => [],
    demandRuns: async () => 0,
    splitCells: async () => [],
    rhythmCells: async () => [],
    flowRows: async () => [],
    ...overrides,
  }
}
