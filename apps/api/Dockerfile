# Build from the repository root: docker build -f apps/api/Dockerfile .
# With --target migrate, the image that brings the database up to date before a new version.
FROM node:24-trixie-slim AS base
ENV COREPACK_HOME=/opt/corepack
RUN corepack enable
WORKDIR /app
COPY .npmrc .pnpmfile.cjs package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY packages/shared/package.json packages/shared/
COPY packages/telemetry/package.json packages/telemetry/

FROM base AS build
RUN pnpm install --frozen-lockfile --filter @forge/api...
COPY apps/api/prisma.config.ts apps/api/
COPY apps/api/prisma apps/api/prisma
WORKDIR /app/apps/api
# The configuration needs a URL, but generating the client does not connect to it.
RUN DATABASE_URL=postgresql://unused pnpm exec prisma generate

FROM base AS dependencies
RUN pnpm install --frozen-lockfile --prod --filter @forge/api...

FROM base AS migrate-dependencies
COPY packages/migrate/package.json packages/migrate/
RUN pnpm install --frozen-lockfile --prod --filter @forge/migrate

FROM node:24-trixie-slim AS runtime
# Nothing here installs packages, and npm's own dependencies are often in need of a patch.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx \
  /usr/local/bin/corepack /usr/local/bin/yarn* /opt/yarn*
ENV NODE_ENV=production

FROM runtime AS migrate
WORKDIR /app/packages/migrate
COPY --from=migrate-dependencies /app /app
COPY apps/api/prisma.config.ts ./
COPY apps/api/prisma prisma
USER 1000:1000
ENV CHECKPOINT_DISABLE=1
CMD ["./node_modules/.bin/prisma", "migrate", "deploy"]

FROM runtime
WORKDIR /app/apps/api
COPY --from=dependencies /app /app
COPY packages/shared/src /app/packages/shared/src
COPY packages/telemetry/src /app/packages/telemetry/src
COPY apps/api/templates templates
COPY apps/api/src src
COPY --from=build /app/apps/api/src/generated src/generated
USER 1000:1000
EXPOSE 3000
CMD ["node", "src/server.ts"]
