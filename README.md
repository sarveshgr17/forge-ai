# Forge.ai

Describe a web app, watch an AI write it file by file, edit the code yourself, go back to any version, run it in an isolated live preview, and publish it for everybody. Forge.ai is multi-tenant: it runs code that strangers and a language model wrote, next to other people's projects.

It is a TypeScript monorepo with two runtime boundaries. The **control plane** holds the data and every secret. The **execution plane** runs untrusted code and holds none of them.

## Architecture

```mermaid
flowchart TB
  browser([Browser])

  subgraph control [Control plane]
    web["apps/web<br/>Nginx, React, Monaco"]
    api["apps/api<br/>Fastify modular monolith"]
    pg[(Postgres 17)]
    redis[(Redis 7<br/>BullMQ)]
    s3[(S3<br/>content-addressed blobs)]
  end

  subgraph execution [Execution plane]
    runner["apps/runner<br/>SandboxProvider"]
    proxy["apps/preview-proxy"]
    subgraph sandboxes [Untrusted: one network or pod each]
      sandbox["Sandbox<br/>Docker, or gVisor on Kubernetes"]
    end
  end

  gemini([Gemini])
  npm([npm registry])

  browser -- "HTTPS, SSE" --> web -- "/api" --> api
  browser -- "ticket, then cookie" --> proxy
  api --> pg
  api --> redis
  api --> s3
  api --> gemini
  redis -- jobs --> runner
  runner -- "internal API: status, presigned URLs" --> api
  runner -- "files as a tar" --> sandbox
  proxy -- "HTTP, WebSocket" --> sandbox
  proxy -- "published files, app data" --> api
  redis -- "slug to sandbox" --> proxy
  sandbox --> npm
```

| Path | What it is |
|---|---|
| `apps/api` | Auth, projects, files, snapshots, AI, billing. Fastify 5, Prisma 7 |
| `apps/web` | React 18, TanStack Query, Monaco, Tailwind CSS |
| `apps/runner` | Creates, fills and removes sandboxes. Has no database or storage credentials |
| `apps/preview-proxy` | The only way into a sandbox. Also serves published apps |
| `packages/shared` | Zod schemas, typed SSE events and error codes, for both ends |
| `infra`, `k6`, `e2e` | Kubernetes manifests, observability, load test, end-to-end tests |

## Engineering highlights

- **Sessions.** EdDSA access tokens of 15 minutes, only ever in memory. Refresh tokens rotate, and using one twice ends the whole family. A Web Lock makes all tabs share one refresh, so they never trip that alarm themselves.
- **RBAC that fails closed.** A project route that does not declare a role stops the API from starting. Outsiders get the same 404 as for a project that does not exist.
- **Versioned files.** Snapshots point at S3 blobs named by their SHA-256. The head moves by compare-and-swap under a row lock, so two writers cannot overwrite each other.
- **AI turns.** A tool loop on the Vercel AI SDK v7, streamed as typed events. All of a turn's files become one snapshot, or none do. Tokens are reserved in a Postgres ledger before each call and settled once, also after a disconnect or a crash.
- **Sandboxes.** One `SandboxProvider` interface with two adapters: hardened Docker containers for local work and CI, and gVisor pods under PSA `restricted` on Kubernetes. Both pass the same contract tests. Every sandbox has an idle limit, a hard limit and a reconciler behind it.
- **Private previews.** The API signs a ticket that works once within 60 seconds. The proxy exchanges it for a cookie that opens one preview, and never shows that cookie to the app inside.
- **Publishing.** An app is built once and served as files, so it costs nothing while nobody looks. A build that fails leaves the old version up.
- **A backend for generated apps.** Accounts and collections with five tested kinds of access, on the app's own origin. Preview and published app keep separate data.
- **Observability.** OpenTelemetry traces from the request through the queue to the runner, Prometheus metrics without user or project IDs, a Grafana dashboard and alerts.

The reasons, and what each choice costs, are in [108 short decision records](docs/DECISIONS.md).

## Quick start

You need Docker 28 or later with Compose. No `.env` is needed.

```bash
docker compose up -d --build --wait
```

Open <http://localhost:5173>. The emails that Forge.ai sends, such as the link to confirm your address, arrive in a local inbox at <http://localhost:8025> and go nowhere else. To send real ones, set `SMTP_URL` and `EMAIL_FROM` in `.env`. Published apps are at `http://<name>.apps.localhost:3002`, for this computer only.

Everything but chat works without a key. For chat, put a Gemini key in `.env` and run the command again:

```bash
echo 'GOOGLE_GENERATIVE_AI_API_KEY=...' >> .env
```

With Prometheus, Tempo and Grafana, whose dashboard is at <http://localhost:3003>:

```bash
docker compose --profile obs up -d --build --wait
```

## Tests

You need Node 24, pnpm 10 and the running stack. The tests use real Postgres, Redis, S3 and Docker, and fail if these are missing. No test calls Google or Stripe.

```bash
pnpm install
cp .env.example .env              # if you have none
pnpm --filter api db:generate

pnpm typecheck
pnpm lint
pnpm test        # unit and integration
pnpm test:e2e    # browser, attacks on tenants and sandboxes, and killed processes
pnpm test:k8s    # gVisor, PSA and NetworkPolicy; needs a local cluster such as k3s, with runsc
```

Run the suites one after another. Together they need more memory than a laptop has to spare.

## Load test

k6 sends reads, edits and AI turns through Nginx, at fixed arrival rates, to one API process. **The model is a stand-in**, `scripts/fake-gemini.ts`, which takes 150 ms for each of a turn's two steps. The chat numbers therefore show what the platform adds, not how long Gemini takes.

Measured on an Intel i5-13500H under WSL2 with 7.6 GB of RAM, with k6 on the same machine and `DATABASE_POOL_SIZE=30`:

| | p95 | p99 |
|---|---|---|
| Reads | 58 ms | 93 ms |
| Edits, each a new snapshot | 144 ms | 221 ms |
| Chat, until the stream starts | 105 ms | 120 ms |
| Chat, the full turn | 673 ms | 714 ms |

The average was 136 requests a second with 0% errors. One API process is saturated at about 250 to 300.

```bash
docker compose -f docker-compose.yml -f k6/compose.yml --profile obs up -d --build --wait
docker compose -f docker-compose.yml -f k6/compose.yml run --rm k6
docker compose up -d --wait       # back to the usual API
```

## Security

The [threat model](docs/THREAT_MODEL.md) goes through both planes with STRIDE. It names the test behind each mitigation, and lists what is not solved. Two things to know first:

- Docker sandboxes share the host's kernel. They are for local work and CI. Production needs the Kubernetes provider.
- The manifests in `infra/k8s` have placeholder host names and no Ingress or TLS. The threat model lists what production needs.

Trivy finds no HIGH or CRITICAL vulnerability that has a fix in any of the five images. CI scans them again on each push.

## Documentation

- [SPEC.md](docs/SPEC.md): what it does
- [PLAN.md](docs/PLAN.md): the ten milestones
- [SCHEMA.md](docs/SCHEMA.md): tables, constraints and locks
- [DECISIONS.md](docs/DECISIONS.md): why it is built this way
- [THREAT_MODEL.md](docs/THREAT_MODEL.md): what can go wrong
