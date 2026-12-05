import { z } from 'zod'

const EnvShape = z.object({
  // 'prod' or 'dev', the `deployment.environment.name` of every signal (the plist sets prod); prod needs GIT_SHA to be a commit.
  APP_ENV: z.enum(['prod', 'dev']).default('dev'),
  // HTTP listen port. Defaults to 4000 (prod). Local dev overrides to 4040 via
  // apps/api/.env.local.tpl so a local run never collides with another :4000.
  PORT: z.coerce.number().int().default(4000),
  // Listen address. Unset: 127.0.0.1 when DASHBOARD_DIR is set (the native runtime
  // fails closed, see `Env` below), 0.0.0.0 otherwise so the Docker deployment
  // stays reachable. An explicit non-empty value wins; an empty one counts as unset.
  HOST: z.string().optional(),
  // Built SPA directory. Set = this one process also does what nginx + Traefik
  // did (static files, `/api` prefix strip, OTLP relay — see serve-dashboard.ts).
  // Empty (the default) = API only, routes at the root.
  DASHBOARD_DIR: z.string().default(''),
  // 'true' / 'false' only: z.coerce.boolean() would turn 'false' into true.
  // The commit the release was built from (the LaunchAgent plist sets it): `GET /health` answers it as `version`, and the
  // telemetry's `service.version` is its first seven characters.
  GIT_SHA: z.string().default('unknown'),
  CRONS_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),
  DATABASE_URL: z.string().min(1),
  API_SECRET: z.string().min(1),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.string().default('http://127.0.0.1:4318'),
  // `authorization=<ingestion key>`: sent with every export (index.ts parses it) and by the dashboard's OTLP relay.
  OTEL_EXPORTER_OTLP_HEADERS: z.string().default(''),
  OTEL_SERVICE_NAME: z.string().default('argo-api'),
  // The machine this process runs on (`host.name`, contract: vps docs/observability.md). Unset = no host.name.
  OTEL_HOST_NAME: z.string().default(''),
  UPTIME_KUMA_URL: z.string().default(''),
  UPTIME_KUMA_USERNAME: z.string().default('admin'),
  UPTIME_KUMA_PASSWORD: z.string().default(''),
  TICKTICK_API_KEY: z.string().default(''),
  // The mail core (repo ~/SourceRoot/email-gateway, apps/mail-core) on this host's loopback port: it holds the
  // one Google grant, and /calendar reads Google Calendar from it with Argo's bearer. An empty token answers
  // 503 (local dev). MAIL_CORE_REDIRECT_URL is the callback URL of the core's Google client; its origin is
  // where the owner re-consents (the reauth banner's link). Empty: the banner has no link.
  MAIL_CORE_URL: z.string().default('http://127.0.0.1:7742'),
  MAIL_CORE_TOKEN: z.string().default(''),
  MAIL_CORE_REDIRECT_URL: z.string().default(''),
  // /mail/cleanup/* (the owner's cleanup page). The session token is the mail core's caller `session`, the only one
  // that may execute a batch; the owner key is a second secret only the owner's browser holds, because API_SECRET is
  // shared with machine callers. Either one empty keeps every cleanup route closed.
  MAIL_CORE_SESSION_TOKEN: z.string().default(''),
  MAIL_CLEANUP_OWNER_KEY: z.string().default(''),
  M365_MCP_BASE_URL: z
    .string()
    .default('https://iu-m365-mcp.kindmushroom-c7823c35.westeurope.azurecontainerapps.io'),
  DATA_DIR: z.string().default('./data'),
  GARMIN_API_KEY: z.string().default(''),
  DOCKER_HOMELAB_URL: z.string().default(''),
  HOMELAB_TAILSCALE_IP: z.string().default(''),
  DOCKER_VPS_URL: z.string().default(''),
  GARMIN_BACKFILL_DAYS: z.coerce.number().default(7),
  GARMIN_ACTIVITIES_INITIAL_BACKFILL_DAYS: z.coerce.number().default(60),
  GARMIN_HEARTBEAT_URL: z.string().default(''),
  ATLASSIAN_BASE_URL: z.string().default(''),
  JIRA_EMAIL: z.string().default(''),
  JIRA_API_TOKEN: z.string().default(''),
  JIRA_BOARD_ID: z.coerce.number().int().default(272),
  JIRA_DEFAULT_PROJECT_KEY: z.string().default('EP'),
  JIRA_DEFAULT_TEAM_OPTION_ID: z.string().default('10561'),
  GITLAB_BASE_URL: z.string().default('https://gitlab.com'),
  GITLAB_TOKEN: z.string().default(''),
  HARDCOVER_API_KEY: z.string().default(''),
  // Homelab reading link. Each is an argv split on whitespace (no shell, no quoting).
  // SOURCE: its stdout is `{"stats":[...]}`, the body the pull upserts; pulled when the
  // reading page opens (throttled) and before the daily Hardcover sync.
  // SINK: receives the `GET /reading` JSON on stdin; run after the Hardcover sync and after a pull.
  // Empty (the default) switches the respective direction off.
  READING_STATS_SOURCE_CMD: z.string().default(''),
  READING_SHELF_SINK_CMD: z.string().default(''),
  // Self-hosted Open-Meteo instance (a stock Open-Meteo binary, same API
  // contract as api.open-meteo.com), e.g. https://weatherorb.mini.jkrumm.com.
  // Empty (the default) keeps the astro window's DWD ICON cloud upstream on
  // the public API, byte-for-byte unchanged. Set to point ONLY that upstream
  // at the self-hosted instance — see `clients/astro-upstreams.ts`. A
  // self-hosted failure degrades the existing dwd-icon health flag exactly
  // like a public-API failure; it never silently falls back to the public API.
  WEATHERORB_SELFHOSTED_URL: z.string().default(''),

  // Finance vault service (`fin serve`, repo ~/SourceRoot/finances): a loopback-only HTTP service on
  // this host. Argo's /finance/* routes relay to it with the service bearer. The token only lets Argo
  // talk to the service; the vault key stays in the browser's unlock request and the service's memory.
  FIN_SERVICE_PORT: z.coerce.number().int().default(4581),
  FIN_SERVICE_TOKEN: z.string().default(''),

  // ClickStack's ClickHouse HTTP interface over the tailnet (read-only user `argo_ro`, contract: vps
  // docs/observability.md §Dashboard read access). The Line page reads linewatch's history from it; empty
  // (the default) switches the read path off and `/line/*` answers 503.
  CLICKHOUSE_URL: z.string().default(''),
  CLICKHOUSE_USER: z.string().default('argo_ro'),
  CLICKHOUSE_PASSWORD: z.string().default(''),

  // The paper CLI (repo ~/SourceRoot/paper) and the hc client that runs it in a herdr-core child (a
  // launchd-born process cannot read the SMB share). Empty (the default) means `~/.local/bin/paper` / `hc`;
  // the tests point both at fakes.
  PAPER_BIN: z.string().default(''),
  HC_BIN: z.string().default(''),

  // modelpick server (repo ~/SourceRoot/modelpick): loopback-only and read-only, so no service token.
  // Argo's /models/* routes relay to it.
  MODELPICK_PORT: z.coerce.number().int().default(7727),

  // aiComplete — the model named by DEEPSEEK_MODEL, called directly on the IU
  // unified endpoint's OpenAI-compatible transport. The same public endpoint
  // serves local + prod. DEEPSEEK_BASE_URL must include the OpenAI path
  // prefix; aiComplete appends `/chat/completions`. The model
  // live-verifies as EU-resident (Azure Sweden Central, via IU response headers)
  // — Azure deployment type (Regional/Data-Zone-EU vs Global) is unconfirmed;
  // see modelpick/docs/decisions/hermes-brain.md.
  DEEPSEEK_BASE_URL: z.string().default(''),
  DEEPSEEK_API_KEY: z.string().default(''),
  DEEPSEEK_MODEL: z.string().default('deepseek-v4.1-flash'),
  // Top-level `reasoning_effort` sent with every DEEPSEEK_MODEL call (aiComplete).
  // `high` is the settled choice for this mid-size, single-shot lane — see
  // modelpick/docs/decisions/model-configs.md. Enum is the set live-probed for
  // deepseek-v4.1-flash ("medium" is not accepted).
  DEEPSEEK_REASONING_EFFORT: z.enum(['low', 'high', 'xhigh', 'max']).default('high'),
})

export const Env = EnvShape.transform((parsed) => ({
  ...parsed,
  HOST: parsed.HOST?.trim() || (parsed.DASHBOARD_DIR ? '127.0.0.1' : '0.0.0.0'),
}))

export type Config = z.output<typeof Env>

/** The configuration from an environment; the process's own is parsed once, in index.ts. */
export function parseEnv(source: Record<string, string | undefined>): Config {
  return Env.parse(source)
}

// Compatibility, deleted by the last group row: modules that have not moved to `deps.config` still read
// `env.<KEY>`. A key is read on first use, from the environment as it was at import, so importing the root
// needs no variable. With an incomplete environment each key is parsed on its own.
const snapshot = { ...Bun.env }
let full: Config | undefined

function readKey(key: keyof Config): unknown {
  full ??= Env.safeParse(snapshot).data
  if (full) return full[key]
  return EnvShape.shape[key as keyof typeof EnvShape.shape].parse(snapshot[key])
}

export const env: Config = new Proxy({} as Config, {
  get(read, key) {
    if (!(key in read)) Reflect.set(read, key, readKey(key as keyof Config))
    return Reflect.get(read, key)
  },
})
