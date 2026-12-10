#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
for tool in initdb pg_ctl postgres createdb dropdb psql node; do command -v "$tool" >/dev/null || { echo "Missing local tool: $tool" >&2; exit 1; }; done
if [[ "$(id -u)" == 0 ]]; then echo 'Run as an unprivileged user.' >&2; exit 1; fi
cluster_dir=$(mktemp -d /tmp/debro-edgar-pg.XXXXXXXX)
cleanup() { pg_ctl -D "$cluster_dir/data" -m immediate -w stop >/dev/null 2>&1 || true; node -e 'require("node:fs").rmSync(process.argv[1],{recursive:true})' "$cluster_dir"; }
trap cleanup EXIT
initdb --no-locale -A trust -U debro_fixture -D "$cluster_dir/data" >/dev/null
pg_ctl -D "$cluster_dir/data" -l "$cluster_dir/postgres.log" -o "-h '' -k $cluster_dir -p 5432" -w start >/dev/null
# Exercise the documented least-privilege runtime role grants from migration 0010.
psql -X -q -h "$cluster_dir" -p 5432 -U debro_fixture -d postgres -c "CREATE ROLE debro_canary_runtime"
run_suite() {
  local suite=$1 database=$2
  createdb -h "$cluster_dir" -p 5432 -U debro_fixture "$database"
  psql -X -v ON_ERROR_STOP=1 -q -h "$cluster_dir" -p 5432 -U debro_fixture -d "$database" -f db/migrations/0009_edgar_snapshots.sql
  psql -X -v ON_ERROR_STOP=1 -q -h "$cluster_dir" -p 5432 -U debro_fixture -d "$database" -f db/migrations/0010_edgar_refresh_passes.sql
  DEBRO_TEST_POSTGRES_SOCKET="$cluster_dir" DEBRO_TEST_POSTGRES_DATABASE="$database" node --test "tests/edgar/$suite"
  dropdb -h "$cluster_dir" -p 5432 -U debro_fixture "$database"
}
run_suite postgres.test.mts debro_edgar_fixture
run_suite refresh.test.mts debro_edgar_refresh_fixture
