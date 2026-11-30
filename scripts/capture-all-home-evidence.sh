#!/bin/sh
# Recapture all Home evidence modes against the isolated fixture server.
set -e
PAGE="$1"
[ -n "$PAGE" ] || { echo "usage: capture-all-home-evidence.sh <orcaPageId>"; exit 1; }
cd "$(dirname "$0")/.."

capture() {
  MODE="$1"; ENV="$2"
  echo "=== $MODE ==="
  lsof -ti tcp:3199 | xargs -r kill -9 2>/dev/null || true
  sleep 1
  env $ENV node scripts/check-auth-http.mjs --skip-build --serve-browser >/tmp/home-server-$MODE.log 2>&1 &
  SRV=$!
  for i in $(seq 1 90); do
    if grep -q "Synthetic browser server ready" /tmp/home-server-$MODE.log 2>/dev/null; then break; fi
    if ! kill -0 $SRV 2>/dev/null; then echo "server failed"; tail -5 /tmp/home-server-$MODE.log; exit 1; fi
    sleep 1
  done
  COOKIE=$(cut -d';' -f1 /tmp/debro-xstocks-browser-cookie.txt | sed 's/^privy-token=//')
  orca cookie set --page "$PAGE" --name privy-token --value "$COOKIE" --domain 127.0.0.1 --path / --json >/dev/null
  node scripts/capture-home-evidence.mjs "$PAGE" "$MODE" > /tmp/home-capture-$MODE.log 2>&1 && echo "$MODE OK" || { echo "$MODE FAILED"; tail -5 /tmp/home-capture-$MODE.log; kill $SRV 2>/dev/null; exit 1; }
  kill $SRV 2>/dev/null || true
}

capture default ""
capture populated "DEBRO_OFFLINE_PORTFOLIO_MODE=populated"
capture partial "DEBRO_OFFLINE_PORTFOLIO_MODE=partial"
capture unavailable "DEBRO_OFFLINE_PORTFOLIO_MODE=rpc-error"
capture catalog-error "DEBRO_OFFLINE_CATALOG_MODE=error"

node scripts/merge-home-evidence.mjs
rm -f docs/evidence/home-redesign/checks-*.json
echo "All modes captured and home-checks.json assembled."
