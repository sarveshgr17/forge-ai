# Build from the repository root: docker build -f apps/runner/Dockerfile .
FROM node:24-trixie-slim
ENV COREPACK_HOME=/opt/corepack
RUN corepack enable
WORKDIR /app

COPY .npmrc package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/runner/package.json apps/runner/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile --prod --filter @forge/runner...

COPY packages/shared packages/shared
COPY apps/runner apps/runner
WORKDIR /app/apps/runner

USER node
ENV NODE_ENV=production
CMD ["node", "src/index.ts"]
