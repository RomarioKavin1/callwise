#!/usr/bin/env bash
# Sync the source to OCI_ARM_1:~/callwise and (re)start the market agent + tunnel.
# The remote .env is a whitelist: the CW_* keys the market needs (market, momo, newsy Hedera keys; the market's
# Sepolia key for ENS stats), SEPOLIA_RPC, CALLWISE_ENS, ANTHROPIC_API_KEY, and SEPOLIA_OWNER_KEY (the ENS root
# owner, testnet only: `POST /sellers/register` uses it to create outside sellers' subnames and grant their roles).
# Never HEDERA_OPERATOR_KEY, the buyer key or the sellers' Sepolia keys.
set -euo pipefail
HOST=${CALLWISE_HOST:-OCI_ARM_1}
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
ssh "$HOST" 'mkdir -p ~/callwise/app ~/callwise/data && chmod 700 ~/callwise'
rsync -az --delete \
  --exclude node_modules --exclude .git --exclude .claude --exclude '.env*' --exclude '.state' --exclude '.state.json' \
  --exclude '*.log' --exclude '*.keys.json' --exclude '.next' --exclude 'spikes' \
  "$ROOT/" "$HOST:callwise/app/"
scp -q "$ROOT/deploy/callwise/docker-compose.yml" "$ROOT/deploy/callwise/docker-compose.buyer.yml" "$HOST:callwise/"
# Remote .env: whitelist of keys, values never printed.
grep -E '^(HEDERA_NETWORK|CW_MARKET_ID|CW_MARKET_KEY|CW_MARKET_EVM|CW_MOMO_ID|CW_MOMO_KEY|CW_MOMO_EVM|CW_NEWSY_ID|CW_NEWSY_KEY|CW_NEWSY_EVM|CW_BUYER_ID|CW_BUYER_EVM|CW_MARKET_SEPOLIA_KEY|CW_MARKET_SEPOLIA_ADDR|SEPOLIA_OWNER_KEY|SEPOLIA_RPC|CALLWISE_ENS|ANTHROPIC_API_KEY|CALLWISE_[A-Z_]+)=' "$ROOT/.env" \
  | grep -vE '^(HEDERA_OPERATOR_KEY)=' \
  | ssh "$HOST" 'umask 077 && cat > ~/callwise/.env'
# Seed state once (topics + the ledger hash chain stay linear); never overwrite the host's newer state.
if [ -f "$ROOT/apps/callwise-market/.state/state.json" ] && ssh "$HOST" '[ ! -f ~/callwise/data/state.json ]'; then
  scp -q "$ROOT/apps/callwise-market/.state/state.json" "$HOST:callwise/data/state.json"
fi
ssh "$HOST" 'cd ~/callwise && sudo chown -R 1000:1000 data && docker compose up -d --build && docker compose ps'
# Hand the market its public URL (quick tunnel) so it publishes the buy endpoint to ENS. Only the market is
# recreated, so the tunnel (and its URL) stays up.
URL=""
for i in $(seq 1 20); do
  URL=$(ssh "$HOST" 'cd ~/callwise && docker compose logs tunnel 2>/dev/null | grep -o "https://[a-z0-9-]*\.trycloudflare\.com" | tail -1' || true)
  [ -n "$URL" ] && break; sleep 3
done
if [ -n "$URL" ]; then
  ssh "$HOST" "cd ~/callwise && grep -v '^CALLWISE_PUBLIC_URL=' .env > .env.tmp; echo 'CALLWISE_PUBLIC_URL=$URL' >> .env.tmp; umask 077; mv .env.tmp .env && docker compose up -d --force-recreate --no-deps market >/dev/null 2>&1"
  echo "public URL: $URL"
else
  echo "tunnel URL not found yet; re-run or check: ssh $HOST 'cd ~/callwise && docker compose logs tunnel'"
fi
