#!/usr/bin/env bash
# Sync the source to OCI_ARM_1:~/hearsay and (re)start the worker container.
# The remote .env gets only the worker's keys: Hedera testnet, Anthropic, and the brake page key
# (a throwaway that only holds ROLE_REGISTRAR on the brake registry). Never the Sepolia owner or judge keys.
set -euo pipefail
HOST=${HEARSAY_HOST:-OCI_ARM_1}
ROOT=$(cd "$(dirname "$0")/.." && pwd)
ssh "$HOST" 'mkdir -p ~/hearsay/app ~/hearsay/data && chmod 700 ~/hearsay'
rsync -az --delete \
  --exclude node_modules --exclude .git --exclude .claude --exclude '.env*' \
  --exclude '.state.json' --exclude '.brakes.json' --exclude '*.log' --exclude '*.keys.json' \
  "$ROOT/" "$HOST:hearsay/app/"
scp -q "$ROOT/deploy/docker-compose.yml" "$HOST:hearsay/docker-compose.yml"
scp -q "$ROOT/deploy/README.md" "$HOST:hearsay/README.md"
# Remote .env: whitelist of keys, values never printed.
grep -E '^(HEDERA_NETWORK|HEDERA_OPERATOR_ID|HEDERA_OPERATOR_KEY|HCS_TOPIC_ID|HEDERA_MAINNET_RPC|CHAINLINK_HBAR_USD|SEPOLIA_RPC|ENS_NAME|ENS_PAGE_KEY|ANTHROPIC_API_KEY|HEARSAY_[A-Z_]+)=' "$ROOT/.env" \
  | ssh "$HOST" 'umask 077 && cat > ~/hearsay/.env'
# Seed state once (keeps the HCS hash chain linear); never overwrite the host's newer state.
if ssh "$HOST" '[ ! -f ~/hearsay/data/.state.json ]'; then
  scp -q "$ROOT/apps/worker/.state.json" "$HOST:hearsay/data/.state.json"
fi
ssh "$HOST" 'cd ~/hearsay && sudo chown -R 1000:1000 data && docker compose up -d --build && docker compose ps'
