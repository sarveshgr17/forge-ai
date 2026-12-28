# What every preview runs in. The runner adds the limits: see apps/runner/src/providers/docker.ts.
# Built from the root of the repository, for the starter app's package.json.
FROM node:24-trixie-slim

# /workspace and /tmp are mounted as size-limited memory; the rest is read-only.
RUN mkdir /workspace /opt/starter && chown node:node /workspace /opt/starter
USER node

# The packages of the starter app, so that an install only downloads what an app adds (D99).
COPY --chown=node:node apps/api/templates/starter/package.json apps/api/templates/starter/package-lock.json /opt/starter/
RUN cd /opt/starter && npm ci --no-audit --no-fund --cache /tmp/npm && rm -rf /tmp/npm

WORKDIR /workspace
ENV HOME=/tmp NODE_ENV=development npm_config_update_notifier=false

# The runner starts everything else with exec.
CMD ["sleep", "infinity"]
