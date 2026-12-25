# Build from the repository root: docker build -f apps/runner/Dockerfile .
FROM node:24-trixie-slim AS dependencies
ENV COREPACK_HOME=/opt/corepack
RUN corepack enable
WORKDIR /app
COPY .npmrc .pnpmfile.cjs package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/runner/package.json apps/runner/
COPY packages/shared/package.json packages/shared/
COPY packages/telemetry/package.json packages/telemetry/
RUN pnpm install --frozen-lockfile --prod --filter @forge/runner...

FROM node:24-trixie-slim
# Nothing here installs packages, and npm's own dependencies are often in need of a patch.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx \
  /usr/local/bin/corepack /usr/local/bin/yarn* /opt/yarn*
WORKDIR /app/apps/runner
COPY --from=dependencies /app /app
COPY packages/shared/src /app/packages/shared/src
COPY packages/telemetry/src /app/packages/telemetry/src
COPY apps/runner/src src
USER 1000:1000
ENV NODE_ENV=production
CMD ["node", "src/index.ts"]
