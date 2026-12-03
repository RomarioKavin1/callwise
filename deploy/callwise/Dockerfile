# Callwise market agent. Multi-arch base (the OCI host is aarch64).
FROM node:24-slim
RUN corepack enable && corepack prepare pnpm@10.34.1 --activate
WORKDIR /app
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/callwise-ens ./packages/callwise-ens
COPY packages/callwise-contracts/package.json ./packages/callwise-contracts/package.json
COPY packages/callwise-contracts/deployments ./packages/callwise-contracts/deployments
COPY packages/callwise-contracts/contracts/out/CallEscrow.sol ./packages/callwise-contracts/contracts/out/CallEscrow.sol
COPY apps/callwise-market ./apps/callwise-market
RUN pnpm install --frozen-lockfile --filter callwise-market...
ENV NODE_ENV=production CALLWISE_DATA_DIR=/data CALLWISE_PORT=8790
USER node
WORKDIR /app/apps/callwise-market
CMD ["node_modules/.bin/tsx", "src/main.ts"]
