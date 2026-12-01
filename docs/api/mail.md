# Mail — the email-gateway topics relay

`/mail/*` reads the owner's mail as ranked topics from email-gateway (repo `~/SourceRoot/email-gateway`, README
§Topics). The gateway holds the provider sessions, groups, ranks and summarizes; Argo stores no mail and computes
nothing. Replying and sending are not part of Argo.

| Argo route | Gateway route | Notes |
| ---------- | ------------- | ----- |
| `GET /mail/topics` | `GET /api/topics` | `minImportance` (0-4, gateway default 1), `needsMe`, `state`, `limit`, `cursor` |
| `GET /mail/topics/{id}` | `GET /api/topics/:id` | messages oldest first with one-line summaries, no bodies; 404 unknown |

Every topic and message carries `appUrl`, the original in the gateway's `/app` (its own login).

## Config

| Env | Where it comes from |
| --- | ------------------- |
| `EMAIL_GATEWAY_API_KEY` | `op://vps/email-gateway/ARGO_READ_KEY` (`.env.tpl`): read-only, opens the two topic routes only |
| `EMAIL_GATEWAY_URL` | built by `scripts/launch.sh`: the `mail.` host (tailnet only) under `op://vps/config/DOMAIN` |

The gateway must carry the same key in its env (vps `apps/email-gateway`). Both values empty (local dev) answers 503.

## Failures

503 `{ error: 'mail gateway unavailable', reason }`, `reason` one of `not configured`, `unreachable`,
`key rejected`, `gateway error`, `unexpected answer`. The gateway's own error text is never passed on.

## Privacy

Titles, senders and summaries are private: `/mail` requests get no server span (`lib/trace-filter.ts`, and
the gateway call's span names the route, never a topic id), the
browser SDK ignores `/api/mail/*` and the mail pages are blocked from session replay (`lib/hyperdx-options.ts`).
