# Build from the repository root: docker build -f apps/web/Dockerfile .
FROM node:24-trixie-slim AS build
ENV COREPACK_HOME=/opt/corepack
RUN corepack enable
WORKDIR /app
COPY .npmrc .pnpmfile.cjs package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile --filter @forge/web...
COPY packages/shared packages/shared
COPY apps/web apps/web
WORKDIR /app/apps/web
RUN pnpm build

FROM nginx:1.30.9-alpine
# Fixes that are newer than the base image.
RUN apk upgrade --no-cache
COPY apps/web/nginx.conf /etc/nginx/nginx.conf.template
COPY apps/web/start-nginx.sh /usr/local/bin/start-nginx
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
USER 1000:1000
# Where the API is. A name is looked up again and again, so the API can move.
ENV API_UPSTREAM=api:3000
EXPOSE 8080
ENTRYPOINT ["/bin/sh", "/usr/local/bin/start-nginx"]
CMD []
