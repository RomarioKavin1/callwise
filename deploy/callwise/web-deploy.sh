#!/usr/bin/env bash
# Deploy apps/callwise-web to the Vercel project "callwise" (https://callwise-five.vercel.app).
# The repo root's .vercelignore and .vercel link belong to Hearsay (apps/web), so this builds a staging copy with
# the root workspace files, every workspace package.json, and apps/callwise-web, then deploys that.
# Project settings (in Vercel): root directory apps/callwise-web, install
# `pnpm install --frozen-lockfile --filter callwise-web...`, Node 24.x.
# Usage: deploy/callwise/web-deploy.sh [API_URL]   (API_URL updates NEXT_PUBLIC_CALLWISE_API first)
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
STAGE=${CALLWISE_STAGE:-$(mktemp -d)}
PROJECT_ID=prj_uyK1zzt9W1FaYZiNvH40bMNDjjYZ
ORG_ID=team_DaEg5RS7JFif6wfa9AmFvd5y

rsync -a --delete --exclude node_modules --exclude .next --exclude '.env*' \
  --include '/package.json' --include '/pnpm-lock.yaml' --include '/pnpm-workspace.yaml' --include '/tsconfig.base.json' \
  --include '/.nvmrc' --include '/.gitignore' \
  --include '/apps/' --include '/apps/*/' --include '/apps/*/package.json' \
  --include '/packages/' --include '/packages/*/' --include '/packages/*/package.json' \
  --include '/spikes/' --include '/spikes/package.json' \
  --include '/apps/callwise-web/***' \
  --exclude '*' "$ROOT/" "$STAGE/"
mkdir -p "$STAGE/.vercel"
printf '{"projectId":"%s","orgId":"%s","projectName":"callwise"}\n' "$PROJECT_ID" "$ORG_ID" > "$STAGE/.vercel/project.json"
cd "$STAGE"
if [ -n "${1:-}" ]; then
  vercel env rm NEXT_PUBLIC_CALLWISE_API production --yes >/dev/null 2>&1 || true
  printf '%s' "$1" | vercel env add NEXT_PUBLIC_CALLWISE_API production >/dev/null
  echo "NEXT_PUBLIC_CALLWISE_API -> $1"
fi
vercel deploy --prod --yes 2>&1 | grep -E "Production|Aliased|Error" || true
