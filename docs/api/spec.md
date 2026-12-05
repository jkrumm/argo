# The committed spec: exempt paths

Why each path is outside `openapi.json`. Read it before adding a route under one of these paths.

<!-- moved out of apps/api/AGENTS.md, marker spec-2395-b3e9 -->

Exempt, mirrored in `EXEMPT` of `scripts/spec.ts` (the 410 routes are hidden by design):

- `/openapi`, `/openapi/json`: the plugin's own UI and spec.
- `/astro/tiles/lp/{year}/{z}/{x}/{y}`: a PNG.
- `/finance/status`, `/unlock`, `/lock`, `/sync`, `/sync-runs`, `/finance/api/*` (GET, POST): relay of `fin serve`'s own status and body.
- `/finance/api/market/stream`: server-sent events.
- `/mail/cleanup/*` (GET, POST, PATCH, DELETE): the owner's relay of the mail core's cleanup API, hidden: no machine caller (`docs/api/mail.md` §Cleanup).
- `/models/efficiency`: relay of modelpick's own status and body.
- `/paper/scan/pages/{part}/{page}`, `/paper/inbox/{name}/pdf` and `/thumb`, `/paper/docs/{id}/pdf` and `/text`: images, files and plain text.
