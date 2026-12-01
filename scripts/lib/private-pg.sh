# Sourced by scripts/test.sh and scripts/gen-usage-fixture.sh: a private PostgreSQL 18 cluster that lives for one run.
#
# The cluster listens on a unix socket inside its own temp directory (no TCP port, so nothing it does can reach
# or collide with the shared server), runs without fsync, and is deleted by `pg_stop`. Never source this without
# `trap pg_stop EXIT`.
#
#   pg_start       initdb + start; sets PGHOST, PGUSER, PGPORT for psql and the app
#   pg_stop        stop and delete the cluster
#
# PG_BIN_DIR names the directory of the server binaries; unset, the usual install locations and PATH are tried.

# PostgreSQL 18 is what production runs: a test on another major proves another server.
PG_MAJOR=18

pg_bin_dir() {
  local candidate dir
  for candidate in "${PG_BIN_DIR:-}" "/usr/lib/postgresql/$PG_MAJOR/bin" "/opt/homebrew/opt/postgresql@$PG_MAJOR/bin" "/usr/local/opt/postgresql@$PG_MAJOR/bin"; do
    [[ -n "$candidate" && -x "$candidate/initdb" ]] && { echo "$candidate"; return 0; }
  done
  if dir="$(command -v initdb)"; then
    dir="$(dirname "$dir")"
    # An initdb on PATH counts only when it is the right major.
    [[ "$("$dir/initdb" --version)" == *" $PG_MAJOR."* ]] && { echo "$dir"; return 0; }
  fi
  echo "private-pg: PostgreSQL $PG_MAJOR server binaries not found (install postgresql@$PG_MAJOR or set PG_BIN_DIR)" >&2
  return 1
}

pg_start() {
  PG_BIN="$(pg_bin_dir)" || return 1
  # /tmp, not TMPDIR: a unix socket path is limited to about 100 characters.
  PG_DIR="$(mktemp -d /tmp/argo-pg.XXXXXX)"
  # Without a locale a launchd-started macOS Postgres turns multithreaded at start and dies.
  export LC_ALL=C
  "$PG_BIN/initdb" -D "$PG_DIR/data" --username=postgres --auth=trust --encoding=UTF8 --locale=C --no-sync >"$PG_DIR/initdb.log" 2>&1 \
    || { cat "$PG_DIR/initdb.log" >&2; return 1; }
  # Durability is off: the cluster is thrown away. UTC is what the production server uses.
  "$PG_BIN/pg_ctl" -D "$PG_DIR/data" -l "$PG_DIR/postgres.log" -w -t 60 \
    -o "-c listen_addresses= -c unix_socket_directories=$PG_DIR -c fsync=off -c synchronous_commit=off -c full_page_writes=off -c timezone=UTC" \
    start >/dev/null || { cat "$PG_DIR/postgres.log" >&2; return 1; }
  export PGHOST="$PG_DIR" PGUSER=postgres PGPORT=5432
}

pg_stop() {
  [[ -n "${PG_DIR:-}" && -d "$PG_DIR" ]] || return 0
  "$PG_BIN/pg_ctl" -D "$PG_DIR/data" -m immediate -w stop >/dev/null 2>&1 || true
  rm -rf "$PG_DIR"
}

# The database a test run uses: schema `argo` (the app's migrations create its tables) and schema `usage`
# from the committed fixture, which usage-tracker owns in production.
pg_create_test_database() {
  local fixture="$1"
  "$PG_BIN/createdb" argo
  # The app role runs with search_path=argo; some migrations use unqualified index names.
  "$PG_BIN/psql" -X -q -v ON_ERROR_STOP=1 -d argo \
    -c "CREATE SCHEMA argo" \
    -c "ALTER DATABASE argo SET search_path = argo" \
    -f "$fixture" >/dev/null
}
