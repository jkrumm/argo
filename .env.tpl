# Argo secrets for the native mini deploy: one op:// ref per line, resolved by scripts/launch.sh through
# secrets-run (fail-closed: exit 78 unless every ref resolves to a non-empty value). Non-secret config
# (PORT, DATA_DIR, GIT_SHA, CRONS_ENABLED, ...) lives in deploy/com.jkrumm.argo.plist.template.
#
# DOCKER_VPS_URL stays unset on purpose: the VPS socket-proxy only listens on the VPS's Docker network, so
# only the homelab proxy is configured (the /docker/* routes answer 410). The homelab socket is
# http://<HOMELAB_TAILSCALE_IP>:2376 (the API derives it; tailnet grant tag:devhost -> tag:homelab tcp:2376).
#
# Assembled by launch.sh after resolution: DATABASE_URL (from ARGO_DB_PASSWORD) and
# OTEL_EXPORTER_OTLP_HEADERS (from OTEL_EXPORTER_OTLP_AUTHORIZATION).
ARGO_DB_PASSWORD=op://vps/argo/DB_PASSWORD
API_SECRET=op://common/api/SECRET
OTEL_EXPORTER_OTLP_ENDPOINT=op://mini/agent-workflows/OTEL_EXPORTER_OTLP_ENDPOINT
OTEL_EXPORTER_OTLP_AUTHORIZATION=op://vps/argo/HYPERDX_API_KEY_PROD
TICKTICK_API_KEY=op://common/ticktick/API_KEY
UPTIME_KUMA_URL=op://common/uptime-kuma/URL
UPTIME_KUMA_USERNAME=op://common/uptime-kuma/USERNAME
UPTIME_KUMA_PASSWORD=op://common/uptime-kuma/PASSWORD
UPTIME_KUMA_API_KEY=op://common/uptime-kuma/API_KEY
GARMIN_API_KEY=op://vps/argo/GARMIN_API_KEY
ATLASSIAN_BASE_URL=op://vps/argo/ATLASSIAN_BASE_URL
JIRA_EMAIL=op://vps/argo/ATLASSIAN_EMAIL
JIRA_API_TOKEN=op://vps/argo/ATLASSIAN_API
GITLAB_TOKEN=op://vps/argo/GITLAB_TOKEN
HARDCOVER_API_KEY=op://vps/argo/HARDCOVER_API_KEY
DEEPSEEK_BASE_URL=op://common/anthropic/OPENAI_BASE_URL
DEEPSEEK_API_KEY=op://common/anthropic/API_KEY
# The mail core (loopback :7742, the env.ts default) serves the mail topics (/mail/*) and holds the one Google grant
# (/calendar): Argo's own bearer for it, and the callback URL of the core's Google client (its origin is where the
# owner re-consents).
MAIL_CORE_TOKEN=op://mini/mail-core/ARGO_TOKEN
MAIL_CORE_REDIRECT_URL=op://mini/google-mail-oauth/REDIRECT_URL
# The Mail cleanup page (/mail/cleanup/*): the core's owner bearer (caller `session`, the only one that executes a batch),
# and the owner key that only the owner's browser holds, because API_SECRET is shared with machine callers.
MAIL_CORE_SESSION_TOKEN=op://mini/mail-core/SESSION_TOKEN
MAIL_CLEANUP_OWNER_KEY=op://mini/argo/OWNER_KEY
GARMIN_HEARTBEAT_URL=op://common/garmin-collector/PUSH_URL
HOMELAB_TAILSCALE_IP=op://common/config/HOMELAB_TAILSCALE_IP
FIN_SERVICE_TOKEN=op://mini/finances-service/credential
CLICKHOUSE_PASSWORD=op://vps/clickstack/ARGO_RO_PASSWORD
