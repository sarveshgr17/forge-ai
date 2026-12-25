# Build from the repository root: docker build -f apps/preview-proxy/Dockerfile .
FROM node:24-trixie-slim
ENV COREPACK_HOME=/opt/corepack
RUN corepack enable
WORKDIR /app

COPY .npmrc package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/preview-proxy/package.json apps/preview-proxy/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile --prod --filter @forge/preview-proxy...

COPY packages/shared packages/shared
COPY apps/preview-proxy apps/preview-proxy
WORKDIR /app/apps/preview-proxy

USER node
ENV NODE_ENV=production
EXPOSE 3002
CMD ["node", "src/index.ts"]
