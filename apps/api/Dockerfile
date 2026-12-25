# Build from the repository root: docker build -f apps/api/Dockerfile .
FROM node:24-trixie-slim
ENV COREPACK_HOME=/opt/corepack
RUN corepack enable
WORKDIR /app

COPY .npmrc package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile --filter @forge/api...

COPY packages/shared packages/shared
COPY scripts scripts
COPY apps/api apps/api
WORKDIR /app/apps/api
# The configuration needs a URL, but generating the client does not connect to it.
RUN DATABASE_URL=postgresql://unused pnpm exec prisma generate

USER node
ENV NODE_ENV=production
EXPOSE 3000
# Without pnpm, so that signals reach the server.
CMD ["node", "src/server.ts"]
