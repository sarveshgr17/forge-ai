# Forge.ai

[![CI](https://github.com/sarveshgr17/forge-ai/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/sarveshgr17/forge-ai/actions/workflows/ci.yml)

[Demo](#demo) · [Architecture](#architecture) · [Engineering highlights](#engineering-highlights) · [Quick start](#quick-start) · [Tests](#tests) · [Load test](#load-test) · [Known limitations](#known-limitations--trade-offs) · [Documentation](#documentation)

Describe a web app, watch an AI write it file by file, edit the code yourself, go back to any version, run it in an isolated live preview, and publish it for everybody. Forge.ai is multi-tenant: it runs code that strangers and a language model wrote, next to other people's projects.

It is a TypeScript monorepo with two runtime boundaries. The **control plane** holds the database and master storage credentials. In the **execution plane**, the runner and preview proxy use scoped service tokens, Redis access and credentials for their roles. Untrusted sandboxes receive project files without master credentials, service tokens or presigned URLs.

## Demo

<!-- Paste GitHub-hosted .mp4 URL on its own line below -->
> **3-minute walkthrough video coming soon** — _replace this line with the GitHub asset URL._

- `0:00` — Verified signup and project creation
- `0:30` — AI streaming, file-by-file edits, and atomic snapshot commit
- `1:55` — Isolated live preview launch and manual edit sync
- `2:30` — One-click snapshot restore and security boundaries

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

> **Why two boundaries?**
>
> - Auth, Projects, Snapshots, AI and Billing share one Fastify/Postgres modular monolith. Shared ACID transactions and row locks keep snapshot commits and billing reservations consistent.
> - The modules call each other in-process, avoiding Kafka and the overhead of separate CRUD microservices.
> - `apps/runner` runs untrusted user and AI code in isolated containers or pods. `apps/preview-proxy` controls inbound preview traffic across the sandbox network boundary.

| Path | What it is |
|---|---|
| `apps/api` | Auth, projects, files, snapshots, AI, billing. Fastify 5, Prisma 7 |
| `apps/web` | React 18, TanStack Query, Monaco, Tailwind CSS |
| `apps/runner` | Creates, fills and removes sandboxes. Has no database or storage credentials |
| `apps/preview-proxy` | The only way into a sandbox. Also serves published apps |
| `packages/shared` | Zod schemas, typed SSE events and error codes, for both ends |
| `packages/telemetry` | OpenTelemetry tracing and Prometheus metrics helpers |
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

The reasons, and what each choice costs, are in [the decision records](docs/DECISIONS.md).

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

| Command | Suite |
|---|---|
| `pnpm test` | 1,253 unit and integration tests across 105 files (real Postgres, Redis, S3 and Docker) |
| `pnpm test:e2e` | 45 full-stack E2E tests across 8 files (Playwright, tenant and sandbox attacks, and killed processes) |
| `pnpm test:k8s` | Kubernetes provider and policy suite (gVisor, PSA `restricted` and NetworkPolicy). Requires local k3s with `runsc`. |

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

k6 sends reads, edits and AI turns through Nginx to one API process. Reads ramp up over 15 seconds. Edits and chats run at fixed arrival rates. The benchmark override disables email verification and points the API at `scripts/fake-gemini.ts`, which waits 150 ms for each of two model steps. Chat latency includes those delays.

**The 2027-01-01 run missed the latency and dropped-iteration thresholds** (k6 exit 99). On an Intel i5-13500H under WSL2 with 7.6 GB of RAM, k6 on the same machine, observability enabled and `DATABASE_POOL_SIZE=30`, k6 measured **111.5 requests/s** across 6,537 HTTP requests. It dropped 224 scheduled iterations.

| Request | p95 | p99 |
|---|---:|---:|
| All HTTP requests | 594.71 ms | 9.73 s |
| Reads | 526.3 ms | 9.73 s |
| Edit attempts | 467.36 ms | 7.17 s |
| Chat, until the stream starts | 6.2 s | 9.07 s |
| Chat, full request | 8.59 s | 10.53 s |

Of 233 edit attempts, **227 committed**, 5 returned HTTP 409 (**2.14% conflict rate**) and 1 returned HTTP 500. All six count toward the **0.09% HTTP error rate** (6/6,537). Separately, 45 of 46 chat requests passed the saved-snapshot check.

```bash
docker compose -f docker-compose.yml -f k6/compose.yml --profile obs up -d --build --wait
docker compose -f docker-compose.yml -f k6/compose.yml run --rm k6
docker compose up -d --wait       # back to the usual API
```

## Security

CI runs a digest-pinned Trivy scan on the API, migration, runner, preview proxy and web images. It fails on HIGH or CRITICAL secret findings and vulnerabilities with available fixes.

## Known Limitations / Trade-offs

The [threat model](docs/THREAT_MODEL.md#residual-risks) covers the remaining risks and production requirements.

- Docker sandboxes share the host's kernel. They are for local work and CI. Production needs the Kubernetes provider.
- The manifests in `infra/k8s` have placeholder host names and no Ingress or TLS. Kubernetes sandboxes can reach public IPv4 endpoints over HTTPS.
- A removed member can keep an open preview until its cookie expires, up to one hour.

## Documentation

- [SPEC.md](docs/SPEC.md): what it does
- [PLAN.md](docs/PLAN.md): historical M1–M10 plan
- [SCHEMA.md](docs/SCHEMA.md): tables, constraints and locks
- [DECISIONS.md](docs/DECISIONS.md): why it is built this way
- [THREAT_MODEL.md](docs/THREAT_MODEL.md): what can go wrong
