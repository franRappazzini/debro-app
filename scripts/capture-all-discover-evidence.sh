#!/bin/sh
# Recapture all Discover evidence modes against the isolated fixture server.
# Usage: sh scripts/capture-all-discover-evidence.sh <orcaPageId>
set -e
PAGE="$1"
[ -n "$PAGE" ] || { echo "usage: capture-all-discover-evidence.sh <orcaPageId>"; exit 1; }
cd "$(dirname "$0")/.."

capture() {
  MODE="$1"; ENV="$2"; SCRIPT_MODE="$3"
  echo "=== $MODE ==="
  lsof -ti tcp:3199 | xargs -I{} kill -9 {} 2>/dev/null || true
  sleep 1
  env $ENV node scripts/serve-discover-fixture.mjs >/tmp/discover-server-$MODE.log 2>&1 &
  SRV=$!
  for i in $(seq 1 90); do
    if grep -q "Synthetic browser server ready" /tmp/discover-server-$MODE.log 2>/dev/null; then break; fi
    if ! kill -0 $SRV 2>/dev/null; then echo "server failed"; tail -20 /tmp/discover-server-$MODE.log; exit 1; fi
    sleep 1
  done
  if ! grep -q "Synthetic browser server ready" /tmp/discover-server-$MODE.log 2>/dev/null; then echo "server did not become ready"; tail -20 /tmp/discover-server-$MODE.log; kill "$SRV" 2>/dev/null; exit 1; fi
  COOKIE=$(cut -d';' -f1 /tmp/debro-xstocks-browser-cookie.txt | sed 's/^privy-token=//')
  orca cookie set --page "$PAGE" --name privy-token --value "$COOKIE" --domain 127.0.0.1 --path / --json >/dev/null
  node scripts/capture-discover-evidence.mjs "$PAGE" "$SCRIPT_MODE" > /tmp/discover-capture-$MODE.log 2>&1 && echo "$MODE OK" || { echo "$MODE FAILED"; tail -25 /tmp/discover-capture-$MODE.log; kill "$SRV" 2>/dev/null; exit 1; }
  kill "$SRV" 2>/dev/null || true
}

capture default "" "default"
capture catalog-empty "DEBRO_OFFLINE_CATALOG_MODE=empty" "catalog-empty"
capture unavailable "DEBRO_OFFLINE_CATALOG_MODE=error" "unavailable"

node scripts/merge-discover-evidence.mjs
rm -f docs/evidence/discover-redesign/checks-*.json
echo "All Discover modes captured and discover-checks.json assembled."
