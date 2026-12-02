# API Google and M365 auth

Moved from `apps/api/AGENTS.md`. Read before changing Google or M365 token handling, seeding, access control or re-auth.

## Google (Calendar)

Argo holds no Google credential. The mail core (repo `~/SourceRoot/email-gateway`, `apps/mail-core`, README §Calendar) keeps the one Google grant, from the owner's own Personal-mode project, and serves `GET /api/calendar/events`. `GET /calendar` calls it on the mini's loopback port (`MAIL_CORE_URL`, default `http://127.0.0.1:7742`) with Argo's own bearer (`MAIL_CORE_TOKEN` = `op://mini/mail-core/ARGO_TOKEN` in `.env.tpl`) and maps the events to the shape the dashboard reads (`clients/google-calendar.ts`). Nothing is cached or stored.

What the core's events lack against the old direct read: attendees, organizer and the Meet link (`attendees` is `[]`), and calendars the owner has not ticked in Google Calendar (the core reads the selected ones plus the primary). `webLink` is the event in Google Calendar. Windows over 366 days are cut to 366 (the core refuses more).

### Local dev

`apps/api/.env.local.tpl` does not wire `MAIL_CORE_TOKEN`: the loopback core is the mini's, and a laptop holds no Google data. `/calendar` answers 503 under `bun dev`; for Google-backed features use `bun dev:prod-api`.

### When to re-consent

The core answers 409 `reauth_required` when its Google credential was refused (`invalid_grant`) or never made. `/calendar` then answers 401 `{"error": "reauth_required", "provider": "google", "reauthUrl": "<core consent page>"}`; Today and the calendar page show one banner that links to `reauthUrl`. `reauthUrl` is the origin of `MAIL_CORE_REDIRECT_URL` (`op://mini/google-mail-oauth/REDIRECT_URL`, the callback of the core's Google client) plus `/oauth/google/init`; without it the banner has no link. A person opens the page in a browser signed into the owner's Google account; the core checks the account and stores the refresh token. The consent, its allowlist and the token key are the core's (its README); Argo has no `/oauth/google/*` route. An unreachable core, a rejected key or a Google failure (502 at the core) stays a 503.

## M365 (IU Microsoft 365 MCP)

Wraps the IU M365 MCP server (proxy over Microsoft Graph — calendar, mail, Teams, OneDrive, OneNote, ~270 operations behind 3 meta-tools). Argo never sees the user's IU password; it holds an OAuth refresh token per environment.

### Why bootstrap-script-only

The upstream Azure AD app's redirect-URI allow-list doesn't include `argo.jkrumm.com/api/...` — only the MCP-inspector callback (`http://localhost:6274/oauth/callback/debug`) is allowed. The IT colleague won't widen it without justification. So argo has no in-process OAuth init route; tokens are always installed by a laptop-side bootstrap script that uses the inspector URI, then POSTs the result to `/m365/seed`.

### Token install / refresh

```bash
# One-time per env (each is an independent OAuth grant, separate refresh-token chain):
bun m365:auth          # writes apps/api/data/oauth-tokens.json on the laptop
bun m365:auth:prod     # POSTs to https://argo.jkrumm.com/api/m365/seed
```

Both run `apps/api/scripts/m365-bootstrap.ts`, which spawns a one-shot HTTP server on `localhost:6274`, does its own DCR + PKCE + token exchange against the MCP server, then either writes the file or seeds prod via `POST /m365/seed` (bearer-auth gated by `API_SECRET`). The script prints the IU SSO URL to stdout; you complete it in a browser; the success page lands and the process exits.

### Where tokens live

- **Local:** `apps/api/data/oauth-tokens.json` — gitignored, on the laptop's disk, owned by the user.
- **Prod:** `~/.argo/state/oauth-tokens.json` on the mini (`DATA_DIR`, mode 600), outside every release, so it survives `make deploy`. Copied from the VPS at the 2026-10-30 cutover.

Tokens are NOT stored in 1Password or in env vars — they're per-grant, per-env runtime state. The file holds the M365 slice (`clients/oauth-token-store.ts` is the only writer: in-process mutex, per-provider single-flight refresh, atomic tmp + rename).

The M365 chat/channel labels live in `DATA_DIR/m365-labels.json` (seeded from the committed `apps/api/m365-labels.json` when absent), so they survive deploys and rollbacks; `clients/m365-labels-store.ts` serialises and atomically writes them.

### Refresh behavior

`clients/m365.ts` refreshes the access token automatically when it has less than 5 minutes of life left. Microsoft rotates refresh tokens on every use; we persist the new one each round. Either env stays alive forever as long as it gets called at least once every 90 days (Microsoft's inactivity ceiling). Local and prod do not race — independent grants → independent rotation chains.

### When to re-seed

Re-run `bun m365:auth*` if:

- `/m365/*` returns `M365 not authenticated …` (refresh token revoked, file deleted, or 90-day inactivity expired)
- You changed your IU password (revokes all grants)
- You explicitly want to invalidate the current token and start fresh

The same command both installs and replaces — no clean-up step needed.
