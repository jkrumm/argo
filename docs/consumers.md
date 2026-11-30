# Consumers

Who calls which Argo route, how each caller holds the bearer, and how it reads a failure. Verified 2026-11-30 against the caller code. The cut (backend standard plan, stage 2) marks every route against this file; a route with a caller here moves only after that caller leaves it.

## How to read this

- **Callers** are read from their repos under `~/SourceRoot/`, read only. Each `file:line` is repo-relative: `software-factory/apps/...` means `~/SourceRoot/software-factory/apps/...`. Argo's own files are relative to the argo repo root. A private repo is named only as "a private repo".
- **Bearer** column: where the caller gets the token, as a variable or secret reference. No value appears here. The token is one shared bearer, so it rotates once per server: every row below changes with it.
- **Failure** column: `status` = only the HTTP status or a `curl -f` exit is checked; `body` = the success body is parsed; `error body` = the error body is read into a message or log and not parsed; `health` = the `/health` body fields are read.
- **Route list**: the API defines 203 entries (static parse of the `.get/.post/…` calls with their Elysia prefix, plus the OpenAPI document). The runtime truth is `GET /openapi/json`.

## Callers outside the dashboard

| Caller | Routes | Bearer | Failure | Evidence |
|-|-|-|-|-|
| software-factory: uptime poller | `GET /uptime-kuma/monitors`; URL from `FACTORY_UPTIME_URL` (not in the repo) | `FACTORY_UPTIME_TOKEN`, sent as `Authorization: Bearer`; ref `op://common/api/SECRET` | status (non-2xx logged), then body (snapshot schema, status must be `ready`) | `software-factory/apps/server/src/adapters/uptime/poller.ts:13`, `software-factory/apps/server/src/adapters/uptime/poller.ts:70`, `software-factory/apps/server/src/adapters/uptime/poller.ts:74`, `software-factory/apps/server/src/adapters/uptime/poller.ts:75`, `software-factory/.env.server.tpl:8` |
| dotfiles: jk-status mod | `GET /uptime-kuma/monitors` | `secrets-run read op://common/api/SECRET`, piped to curl as a header (never argv) | body (`.monitors`); any failure keeps the last good count | `dotfiles/config/herdr-app/mods/jk-status/main.js:41` |
| dotfiles: Kuma door | `GET /health` (registry URL `…/api/health`) | none (`/health` is unauthenticated) | status only: the registry entry has no body or keyword check | `dotfiles/kuma-door/registry.json:4`, `apps/api/src/app.ts:95` |
| homelab: verify-monitors | `GET /uptime-kuma/monitors` | `ARGO_TOKEN` env, else `secrets-run read op://common/api/SECRET` | status (`curl -fsS`), then body (array non-empty, `.status` read) | `homelab/scripts/verify-monitors.sh:22`, `homelab/scripts/verify-monitors.sh:25`, `homelab/scripts/verify-monitors.sh:27`, `homelab/scripts/verify-monitors.sh:31` |
| walkingpad-mac: sync daemon (repo `walkingpad-mac`) | `POST /walking-pad/sessions`; `DELETE /walking-pad/sessions/:uuid`; `GET /walking-pad/sessions` (reconcile, paged); `POST /walking-pad/live` | `cfg.Token` as `Authorization: Bearer`; resolved from the secrets cache at spawn, never baked into the plist | status range on writes; reconcile decodes the 2xx body; non-2xx bodies go to a log snippet (error body) | `walkingpad-mac/internal/sync/worker.go:265`, `walkingpad-mac/internal/sync/worker.go:269`, `walkingpad-mac/internal/sync/worker.go:279`, `walkingpad-mac/internal/sync/worker.go:284`, `walkingpad-mac/internal/sync/worker.go:293`, `walkingpad-mac/internal/sync/reconcile.go:102`, `walkingpad-mac/internal/sync/reconcile.go:117`, `walkingpad-mac/internal/sync/reconcile.go:122`, `walkingpad-mac/internal/sync/live.go:177`, `walkingpad-mac/internal/sync/live.go:181`, `walkingpad-mac/internal/sync/live.go:191`, `walkingpad-mac/scripts/install-launch-agent.sh:80` |
| tinycast-extensions: shared client | `/ticktick/*` (see next row) and `/usage/timeseries` | `getSecret("apiToken")`: override, then Keychain, then 1Password | error: non-2xx throws with status and error body text (not parsed); success: JSON, unwrapped from `{data}` | `tinycast-extensions/extension/src/lib/argo.ts:28`, `tinycast-extensions/extension/src/lib/argo.ts:29`, `tinycast-extensions/extension/src/lib/argo.ts:61`, `tinycast-extensions/extension/src/lib/argo.ts:68`, `tinycast-extensions/extension/src/lib/argo.ts:69`, `tinycast-extensions/extension/src/lib/argo.ts:74` |
| tinycast-extensions: TickTick | `GET /ticktick/projects`; `GET /ticktick/projects/:projectId/data`; `POST /ticktick/tasks`; `POST /ticktick/tasks/:taskId`; `POST /ticktick/projects/:projectId/tasks/:taskId/complete`; `DELETE /ticktick/projects/:projectId/tasks/:taskId`; `GET /ticktick/projects` (create form, plain `useFetch`) | shared client above; the create form uses `useAuthHeaders()` | as the shared client (error body text, not parsed) | `tinycast-extensions/extension/src/ticktick/client.ts:10`, `tinycast-extensions/extension/src/ticktick/client.ts:13`, `tinycast-extensions/extension/src/ticktick/client.ts:16`, `tinycast-extensions/extension/src/ticktick/client.ts:22`, `tinycast-extensions/extension/src/ticktick/client.ts:29`, `tinycast-extensions/extension/src/ticktick/client.ts:36`, `tinycast-extensions/extension/src/ticktick/create-task.tsx:31` |
| tinycast-extensions: usage spend | `GET /usage/timeseries` | shared client above | as the shared client | `tinycast-extensions/extension/src/usage/spend.ts:13` |
| tinycast-extensions: quota | `GET /agents/overview`: **no such route** in the API (nearest: `GET /machines/overview`) | shared client above | as the shared client | `tinycast-extensions/extension/src/usage/quota.ts:79`, `apps/api/src/routes/machines.ts:122` |
| personal site (build script) | `GET /usage/timeseries` | `ARGO_TOKEN` env, passed in as an argument | status only (throws with the status code), then body (buckets must be present) | `jkrumm.com/src/utils/token-activity.ts:53`, `jkrumm.com/src/utils/token-activity.ts:72`, `jkrumm.com/src/utils/token-activity.ts:74`, `jkrumm.com/scripts/activity.ts:28` |
| hermes-agent: ops script | `GET /summary`; `GET /uptime-kuma/status`; `GET /uptime-kuma/monitors` | `$API_KEY` from `op://common/api/SECRET` via secrets-run; sent through curl config on stdin, never argv | status must be 200 (`argo_get`), then the body is used | `hermes-agent/scripts/hermes-ops.sh:49`, `hermes-agent/scripts/hermes-ops.sh:297`, `hermes-agent/scripts/hermes-ops.sh:541`, `hermes-agent/scripts/hermes-ops.sh:542`, `hermes-agent/scripts/hermes-ops.sh:586` |
| hermes-agent: briefing coverage | `GET /ticktick/projects`; `GET /ticktick/projects/{pid}/data` | `HOMELAB_API_KEY` env, else the secrets cache | body (`data` key); a failed projects fetch prints a coverage reason | `hermes-agent/scripts/briefing-coverage.py:35`, `hermes-agent/scripts/briefing-coverage.py:144`, `hermes-agent/scripts/briefing-coverage.py:149`, `hermes-agent/scripts/briefing-coverage.py:152`, `hermes-agent/scripts/briefing-coverage.py:161` |
| hermes-agent: project narratives | `POST /agents/narratives`: **no such route** in the API; best-effort | `op://common/api/SECRET` via secrets-run | best-effort, errors swallowed | `hermes-agent/scripts/project-narratives.py:31`, `hermes-agent/scripts/project-narratives.py:85`, `hermes-agent/scripts/project-narratives.py:87` |
| a private repo: stats push | `POST /reading/stats` | `ARGO_API_TOKEN` env | error body read into the exception text (4xx, not retried); 5xx and network retried; 2xx body parsed | `homelab-private/scripts/koinsight_stats_push.py:14`, `homelab-private/scripts/koinsight_stats_push.py:32`, `homelab-private/scripts/koinsight_stats_push.py:185`, `homelab-private/scripts/koinsight_stats_push.py:191`, `homelab-private/scripts/koinsight_stats_push.py:190` |
| argo: verify script | `GET /health` (health: `status` and `commit`); unauthenticated `GET /usage/summary` expects 401; with the bearer: `GET /usage/summary`, `GET /exercises`, `GET /openapi/json`; `GET /` and assets (status only) | `API_SECRET_REF` (`op://common/api/SECRET`) via curl config on stdin | health: body; 401 check: status only; the rest: body must parse as JSON | `scripts/verify.sh:23`, `scripts/verify.sh:46`, `scripts/verify.sh:60`, `scripts/verify.sh:73`, `scripts/verify.sh:80`, `scripts/verify.sh:89`, `scripts/verify.sh:91` |
| argo: M365 bootstrap | `POST /m365/seed` | `API_SECRET` env, sent as `Authorization: Bearer` | status only; a failure throws with the error body text (not parsed) | `apps/api/scripts/m365-bootstrap.ts:36`, `apps/api/scripts/m365-bootstrap.ts:141`, `apps/api/scripts/m365-bootstrap.ts:151`, `apps/api/scripts/m365-bootstrap.ts:156` |
| argo: dashboard (one row) | Eden client on `/api` (same origin): every `api.*` chain; plus plain `fetch` to `/finance/api/*` (finance), `/paper/*` (documents, scan, print), `/models/efficiency`, `/astro/tiles/lp/*` (map tiles), `/oauth/google/init` (sign-in link) | `getToken()` as `Authorization: Bearer` when set (where the browser's token comes from: `lib/auth.ts`) | Eden: the error branch throws in `unwrap()`; plain `fetch` sites check `res.ok` per site, not audited one by one here | `apps/dashboard/src/lib/eden.ts:7`, `apps/dashboard/src/lib/eden.ts:11`, `apps/dashboard/src/lib/api-base.ts:9`, `apps/dashboard/src/features/finance/api/client.ts:53`, `apps/dashboard/src/features/models/api/queries.ts:21`, `apps/dashboard/src/features/calendar/sign-in.ts:21`, `apps/dashboard/src/features/astro-window/map-layers.ts:549` |

## Found while verifying (not fixed here)

- **Daemon name.** The argo route descriptions name the walking-pad daemon `king-smith-walkingpad-mac` (`apps/api/src/app.ts:139`, `apps/api/src/routes/walking-pad.ts:338`). The repo is `walkingpad-mac` (`walkingpad-mac/AGENTS.md:3`). Same origin, different name.
- **Two callers hit routes that do not exist**: `/agents/overview` (tinycast quota) and `/agents/narratives` (hermes narratives). Check both before the cut.
- **Five env names for one bearer**: `FACTORY_UPTIME_TOKEN`, `ARGO_TOKEN`, `ARGO_API_TOKEN`, `API_SECRET`, `HOMELAB_API_KEY` (plus the `op://common/api/SECRET` reference used by the secrets-run callers). The rotation has to update each place.
- Named-only (prompt text, no code): `/m365/calendar/upcoming`, `/calendar`, `/daily-metrics`, `/workouts`, `/weather/forecast`, `/docker/homelab/summary`, `/docker/vps/summary` (hermes cron prompts, `hermes-agent/cron/evening-report.md:42`, `hermes-agent/cron/morning-briefing.prompt.txt:46`).

## Routes no listed caller reaches

68 of 203 entries. Dashboard reach is a static match (Eden chains, path literals and the fetch families above), so a route built at runtime can be missed. Named callers above are not counted here.

```
  DELETE /skinfold-log/:id
  DELETE /weight-log/:id
  DELETE /workout-sets/:id
  DELETE /workouts/:id
  GET /activities/summary
  GET /atlassian/confluence/pages/:id
  GET /atlassian/confluence/pages/:id/children
  GET /atlassian/confluence/recently-updated
  GET /atlassian/confluence/search
  GET /atlassian/confluence/spaces
  GET /atlassian/jira/backlog
  GET /atlassian/jira/create-meta
  GET /atlassian/jira/current-sprint
  GET /atlassian/jira/issue/:key
  GET /atlassian/jira/issues/:key/transitions
  GET /atlassian/jira/me
  GET /atlassian/jira/my-issues
  GET /atlassian/jira/search
  GET /atlassian/jira/sprints
  GET /atlassian/jira/sprints/:sprintId
  GET /atlassian/jira/users/search
  GET /daily-metrics
  GET /docker/homelab/containers
  GET /docker/homelab/logs/:name
  GET /docker/homelab/stats
  GET /docker/homelab/summary
  GET /docker/vps/containers
  GET /docker/vps/logs/:name
  GET /docker/vps/stats
  GET /docker/vps/summary
  GET /gitlab/events/recent
  GET /gitlab/me
  GET /gitlab/merge-requests
  GET /gitlab/projects/:projectId/commits
  GET /gitlab/projects/:projectId/merge-requests/:iid
  GET /gitlab/projects/:projectId/merge-requests/:iid/approvals
  GET /gitlab/projects/:projectId/merge-requests/:iid/discussions
  GET /gitlab/projects/:projectId/releases
  GET /gitlab/users/by-username/:username
  GET /gitlab/users/search
  GET /gmail/emails
  GET /gmail/emails/:id
  GET /m365/team
  GET /m365/tools
  GET /marine/spots
  GET /marine/window
  GET /oauth/google/callback
  GET /usage/breakdown
  GET /usage/headline
  GET /usage/insights
  GET /usage/movers
  GET /weather/forecast
  GET /weight-log
  GET /workout-sets
  GET /workouts/:id
  PATCH /atlassian/jira/issues/:key
  PATCH /workout-sets/:id
  PATCH /workouts/:id
  POST /atlassian/jira/issues
  POST /atlassian/jira/issues/:key/comments
  POST /finance/api/*
  POST /finance/lock
  POST /finance/sync
  POST /finance/unlock
  POST /query
  POST /reading/reconcile
  POST /reading/want-to-read
  POST /workout-sets
```

`GET /openapi/json` is served by the OpenAPI plugin, not a route file.
