# API integrations: Reading and Garmin

Moved from `apps/api/AGENTS.md`. Read before changing `/reading/*` (Hardcover, homelab link) or the Garmin Connect client.

## Reading (Hardcover + homelab link)

Argo reaches out to the homelab over SSH; nothing on the homelab calls Argo (the tailnet ACL forbids it). Two env-configured commands, each an argv split on whitespace (no shell, no quoting; `clients/command.ts`), empty = off. Argo never names the source system behind them.

- `READING_STATS_SOURCE_CMD`: stdout is exactly `{"stats":[...]}`, `{"stats":[]}` when nothing; errors on stderr, non-zero exit). Validated with `StatInputSchema` (0..1000 rows) and upserted through `BookStore.upsertReadingStats`. Pulled when `GET /reading` is served (at most once per 5 min, concurrent requests share one run, 8 s timeout; a failure logs a warning and the page is served from the DB) and at the start of the shelf sync.
- `READING_SHELF_SINK_CMD`: receives the `GET /reading` JSON (`buildReadingShelf(books)`) on stdin. Pushed after the shelf sync (cron and `POST /reading/sync`), after the reconcile (05:30 cron, the second attempt), and after a page-open pull that ran. Fire-and-forget, 20 s timeout, failures logged; one push at a time, requests during a push coalesce into one trailing push. A command's stdout is capped at 5 MB (child killed).
- `GET /reading` pulls whenever `READING_STATS_SOURCE_CMD` is set, so evidence / design-shot / fixture runs must leave it empty (the default; only the production plist sets it). The sync and the page-open pull share one in-flight run.
- Code: `lib/reading-store.ts` (shelf shaping, match review and `createReadingLink`, the `ReadingLink` adapter over the two commands), `lib/reading-link.ts` (pure: schema, pulled-body validation, throttle). Tests: `clients/command.test.ts`, `lib/reading-link.test.ts`, `lib/reading-store.server.test.ts`. Production values live in `deploy/com.jkrumm.argo.plist.template`.

### Ports, jobs and tests of the reading group

`createApp(deps)` mounts `readingRoutes(deps)`; the group's deps are `ReadingPorts` (`ports/reading.ts`), built for production by `composeReading` (`lib/reading-jobs.ts`) and for tests by `fakeDeps` (`ports/fakes.ts`).

- `Hardcover` (`clients/hardcover.ts`, `createHardcover({ apiKey })`): search, fetch, update and insert user book, the shelf. Fake: `fakeHardcover()`, which records its writes.
- `BookStore` (`lib/book-store.ts`, `createBookStore(db)`): every statement of the group (`book`, `user_book`, `reading_stat`, `book_sync_map`). No fake: its tests are `*.server.test.ts` on the run's Postgres.
- `ReadingLink` (above) and `MatchJudge` (`createLlmMatchJudge(config)`, the model call that disambiguates a match; fake: `fakeMatchJudge()`). The clock and logger are `deps.clock` and `deps.log`.
- `ReadingJobs` (`lib/reading-jobs.ts`): `sync` (`cron/hardcover-sync.ts`) and `reconcile` (`cron/hardcover-reconcile.ts`, which runs the match scan of `lib/reading-match.ts` first). The 05:00 and 05:30 crons and `POST /reading/sync` call these; each runs one at a time, a call during a run answers its empty result.
- Tests: `routes/reading.test.ts` (auth, validation, sync through `createApp(fakeDeps())`), `routes/reading.server.test.ts` (every route on Postgres), `cron/hardcover-jobs.server.test.ts` (sync, reconcile and match against `fakeHardcover`), `clients/hardcover.test.ts`, `lib/reading-match.test.ts`. Builders and the table cleaner: `test/reading-seed.ts`.

## Garmin (Connect Personal API)

`cron/garmin-sync.ts` (every 6 h, plus at once on `POST /daily-metrics/refresh`) pulls straight from the official Garmin Connect Personal API through `clients/garmin.ts` (`createGarminClient`, the real `GarminSource` of `src/ports/garmin.ts`; the sync is `createGarminSync` in `cron/garmin-sync.ts`, built once in `compose.ts`); pure DTO → row mapping lives in `lib/garmin-mapping.ts`. Auth is a personal API key (`GARMIN_API_KEY`, `op://vps/argo/GARMIN_API_KEY`) exchanged for a 24 h JWT that the client caches in memory and re-mints when under 1 h is left (and once on a 401). Requests are sequential — rate limits are unpublished. Daily metrics are fetched from the oldest day of the backfill window that is not `completed` (a day with a failed endpoint call stays open), always including yesterday. Neither the schedule nor the refresh runs while `CRONS_ENABLED=false`. The cron stays disabled while `GARMIN_API_KEY` is empty.

- **Upstream 5xx.** Garmin answers 500 or 504 now and then, mostly for days it holds no data for. On the four per-day calls such a span keeps status unset (`argo.upstream.tolerated=true`), so it does not count toward the argo-api error alert; the day stays open and the next sync asks again. A run in which not one per-day call succeeded records an error (`sync_control`, heartbeat `down`). Token, activities, 4xx and transport failures are still error spans.
- **Key rotation.** The key expires at most yearly; Garmin emails a week before. Rotate it in 1Password (`op://vps/argo/GARMIN_API_KEY`), then reseal the mini's secrets cache (`make secrets-seed` on the MacBook, or `ask-human.sh` from the mini) and restart the agent with `make deploy`.
- **Typed SDK.** `src/generated/garmin/` is generated by `@hey-api/openapi-ts` (pinned in `package.json`) from the vendored official spec `specs/garmin-personal-api.openapi.json`: `bun run --cwd apps/api gen:garmin`. The token endpoint is not in the spec; the client calls it directly.
- **No daily `vo2_max`.** The Personal API has no daily max-metrics endpoint, so `daily_metrics.vo2_max` is no longer refreshed (existing values are preserved); activities still carry `vO2MaxValue`.
- Tests: `src/lib/garmin-mapping.test.ts`, `src/lib/garmin-client.test.ts` (both in the CI unit set); the sync and refresh run on `fakeGarmin()` in `cron/garmin-sync.server.test.ts` and `routes/daily-metrics.refresh.server.test.ts`.
