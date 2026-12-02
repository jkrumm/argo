# Mail — the mail core's topics relay

`/mail/*` reads the owner's mail as ranked topics from the mail core (repo `~/SourceRoot/email-gateway`,
`apps/mail-core` README §API and §Triage): one Postgres mirror of every account (Proton and Gmail) on the mini's loopback
port. The core holds the provider sessions, triages each message into a tier, groups, ranks and summarizes; Argo stores
no mail and computes nothing but the page and the filters. Replying and sending are not part of Argo.

| Argo route | Core route | Notes |
| ---------- | ---------- | ----- |
| `GET /mail/topics` | `GET /topics` and `GET /digest?days=30` | `minImportance` (0-4, default 1), `needsMe`, `state`, `limit`, `cursor`. The core answers the open topics whole (at most 500); the filters and the page are Argo's, `cursor` is the offset. `needsMe` marks a topic with a mail of the last 30 days in tier `needs_me` |
| `GET /mail/topics/{id}` | `GET /topics/:id` | messages oldest first with tier, category and a one-line snippet, no bodies; 404 unknown. `direction` is `outbound` when the mail is from the account it sits in |
| `GET /mail/digest` | `GET /digest` | `days` (1-90, default 7): messages per tier, and the open topics with a `needs_me` mail in the window. The core lists at most 20 such topics: `needsMeCapped` says the count may be higher |

Today and the Mail page read the digest (30 days) for "N topics need you" and the per-tier counts; each message of a
topic shows its tier.

## Config

The core is the one `MAIL_CORE_URL` / `MAIL_CORE_TOKEN` pair `/calendar` uses (`docs/api/google-m365.md`):

| Env | Where it comes from |
| --- | ------------------- |
| `MAIL_CORE_TOKEN` | `op://mini/mail-core/ARGO_TOKEN` (`.env.tpl`): Argo's own bearer; the core's audit log names the caller |
| `MAIL_CORE_URL` | default `http://127.0.0.1:7742`, the core's loopback port |

Both values empty (local dev) answers 503; use `bun dev:prod-api` for mail data.

## Failures

503 `{ error: 'mail core unavailable', reason }`, `reason` one of `not configured`, `unreachable`,
`key rejected`, `core error`, `unexpected answer`. The core's own error text is never passed on.

## Privacy

Titles, senders and summaries are private: `/mail` requests get no server span (`lib/trace-filter.ts`, and
the core call's span names the route, never a topic id), the
browser SDK ignores `/api/mail/*` and the mail pages are blocked from session replay (`lib/hyperdx-options.ts`).
