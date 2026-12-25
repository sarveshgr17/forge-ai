# What every preview runs in. The runner adds the limits: see apps/runner/src/providers/docker.ts.
FROM node:24-trixie-slim

# /workspace and /tmp are mounted as size-limited memory; the rest is read-only.
RUN mkdir /workspace && chown node:node /workspace
USER node
WORKDIR /workspace
ENV HOME=/tmp NODE_ENV=development npm_config_update_notifier=false

# The runner starts everything else with exec.
CMD ["sleep", "infinity"]
