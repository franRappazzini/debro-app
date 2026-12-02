#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
for tool in initdb pg_ctl postgres node; do
  command -v "$tool" >/dev/null || { echo "Missing required local tool: $tool" >&2; exit 1; }
done
if [[ "$(id -u)" == 0 ]]; then
  echo "Run as an unprivileged user (initdb refuses root)." >&2
  exit 1
fi
cluster_dir=$(mktemp -d /tmp/debro-tx-pg.XXXXXXXX)
cleanup() {
  pg_ctl -D "$cluster_dir/data" -m immediate -w stop >/dev/null 2>&1 || true
  node -e 'require("node:fs").rmSync(process.argv[1], {recursive:true})' "$cluster_dir"
}
trap cleanup EXIT
initdb --no-locale -A trust -U debro_fixture -D "$cluster_dir/data" >/dev/null
pg_ctl -D "$cluster_dir/data" -l "$cluster_dir/postgres.log" -o "-h '' -k $cluster_dir -p 5432" -w start >/dev/null
DEBRO_TEST_POSTGRES_SOCKET="$cluster_dir" node --test tests/jupiter-integration.test.mts
