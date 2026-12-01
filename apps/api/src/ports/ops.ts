/**
 * The ops group's ports: ClickStack's ClickHouse (the Line and Machines reads) and the Uptime Kuma snapshot
 * that a poller fills and `GET /uptime-kuma/monitors` reads. The adapters are `clients/clickhouse.ts` and
 * `clients/uptime-kuma.ts`; their in-memory fakes are in `ports/fakes.ts`.
 */

export type ChParams = Record<string, string | number>

export type ClickHouse = {
  /** Whether a URL and password are configured; false means every query throws without a request. */
  readonly configured: boolean
  /** Runs one named query; `name` becomes the span name. The SQL must end in `FORMAT JSON`. */
  query<Row>(name: string, sql: string, params?: ChParams): Promise<Row[]>
}

export interface UptimeMonitor {
  id: string
  name: string
  type: string
  url: string | null // null for docker, group, push monitors
  active: boolean
  status: number // 0=DOWN, 1=UP, 2=PENDING, 3=MAINTENANCE
  ping: number | null // ms; null for docker and push monitors
  uptime1d: number | null // ratio 0.0–1.0; null until first uptime event
  uptime30d: number | null // ratio 0.0–1.0; null until first uptime event
  parent: string | null // parent group monitor id; null for top-level monitors
  msg: string | null // message of the newest heartbeat; null until a beat with a message lands
  lastBeatAt: string | null // ISO time of the newest heartbeat; null until the first beat
}

export type ClientStatus = 'warming' | 'ready' | 'stale'

export interface UptimeKumaSnapshot {
  status: ClientStatus
  lastUpdatedAt: string | null
  staleSince: string | null
  lastError: string | null
  monitors: UptimeMonitor[]
}

/** What the route reads: the newest snapshot. The poller that fills it starts and stops in compose.ts. */
export type UptimeSnapshot = { getSnapshot(): UptimeKumaSnapshot }

export type OpsPorts = { clickhouse: ClickHouse; uptime: UptimeSnapshot }
