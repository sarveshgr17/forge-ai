# Build from the repository root: docker build -f apps/web/Dockerfile .
# For local use: Vite serves the production build, and passes /api on. M9 replaces it with Nginx.
FROM node:24-trixie-slim
ENV COREPACK_HOME=/opt/corepack
RUN corepack enable
WORKDIR /app

COPY .npmrc package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile --filter @forge/web...

COPY packages/shared packages/shared
COPY apps/web apps/web
WORKDIR /app/apps/web
RUN pnpm build

USER node
ENV NODE_ENV=production WEB_HOST=0.0.0.0
EXPOSE 5173
# Without pnpm, so that signals reach the server. The bundled configuration is not written to disk.
CMD ["node", "node_modules/vite/bin/vite.js", "preview", "--configLoader", "runner"]
