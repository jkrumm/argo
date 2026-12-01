#!/usr/bin/env bash
# The server tier: every *.server.test.ts (a test that needs a real Postgres) against a private PostgreSQL 18
# that this script starts and deletes (scripts/lib/private-pg.sh). It touches no other database.
# Invoked by `make test-server` and `bun test:api`.
#
#   scripts/test.sh                 the whole server tier
#   scripts/test.sh <bun test args> bun test's flags (--flag=value) and path filters; a filter replaces the default
#
# Schema `usage` (owned by usage-tracker in production) comes from apps/api/src/test/fixtures/usage-schema.sql;
# scripts/gen-usage-fixture.sh rebuilds it. Schema `argo` is created by the tests' own runMigrations().

set -euo pipefail
cd "$(dirname "$0")/.."

# shellcheck source=scripts/lib/private-pg.sh
source scripts/lib/private-pg.sh

trap pg_stop EXIT
trap 'exit 130' INT TERM
pg_start
pg_create_test_database apps/api/src/test/fixtures/usage-schema.sql

# postgres.js cannot take a socket directory from a URL; an empty host falls back to PGHOST, and a host that
# starts with "/" is then the socket directory (path <dir>/.s.PGSQL.<port>).
export DATABASE_URL="postgresql:///argo?schema=argo"
export API_SECRET="${API_SECRET:-argo-test-secret}"

# bun test takes path filters (substrings) and flags. Flags only: the default filter picks the server tier.
filtered=false
for arg in "$@"; do [[ "$arg" != -* ]] && filtered=true; done
if ! $filtered; then set -- "$@" .server.test.ts; fi

status=0
bun test --cwd apps/api --timeout 30000 "$@" || status=$?
exit "$status"
