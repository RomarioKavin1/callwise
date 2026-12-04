# Hearsay worker. Multi-arch base (the OCI host is aarch64).
FROM node:24-slim
RUN corepack enable && corepack prepare pnpm@10.34.1 --activate
WORKDIR /app
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages ./packages
COPY apps/worker ./apps/worker
RUN pnpm install --frozen-lockfile --filter worker...
ENV NODE_ENV=production HEARSAY_DATA_DIR=/data
USER node
WORKDIR /app/apps/worker
CMD ["node_modules/.bin/tsx", "src/loop.ts"]
