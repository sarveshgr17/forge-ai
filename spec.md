# Forge: System Specification

Version 1.1 · 2026-12-14 · Owner: Siz

Forge is a TypeScript clone of Lovable: a user describes an app in chat, an LLM writes the React code, and a live preview updates as the files are written. This document is the single source of truth for what Forge does and how it is built. Code that disagrees with it is a bug, or a spec change that has not been made yet.

---

## 0. How to use this document (read first)

These instructions are for the coding agent and for any human working on Forge.

1. **Read this whole file before starting any phase.** Every phase depends on the conventions in §3 to §11, not only on its own requirements.
2. **Build only the current phase.** §17 lists each phase and its requirement ids. Don't implement requirements from later phases, even when it looks easy.
3. **The spec wins.** If the code needs to differ from the spec (a better design, a missing case, a contradiction), stop and propose a change to `spec.md` first. Make the change only after the human approves it. Then add a line to the change log in §19.
4. **Keywords.** MUST = required. SHOULD = expected unless there is a written reason. MAY = optional.
5. **Traceability.** Every requirement id with non-manual acceptance criteria (for example `AUTH-2`) appears in at least one automated test name; manual-only ids appear in the phase walkthrough. Commit messages name the phase and the ids, for example `phase-2: FILE-1..FILE-4`.
6. **Done means:** every acceptance criterion of the phase's requirements has a passing automated test (or a written manual check where §16 allows one), `pnpm build && pnpm typecheck && pnpm lint && pnpm test` passes, and the phase's exit gate in §17 is shown working.

---

## 1. Product

### 1.1 Goal

A portfolio-grade, cloud-native AI app builder. It shows streaming LLM integration, microservices, an event-driven saga, and running untrusted code safely on Kubernetes.

### 1.2 Core loop

1. A user sends a prompt in a project's chat.
2. The intelligence service streams the LLM reply to the browser.
3. Each finished `<file>` block in the reply becomes a file-save event.
4. The workspace service saves the file to object storage (MinIO).
5. The project's runner (a container or pod running Vite) mirrors the file and hot-reloads.
6. The browser shows the change in the preview at `project-{id}.{PREVIEW_DOMAIN}`.

### 1.3 Users and roles

| Role | Scope | Can |
|---|---|---|
| Visitor | public | sign up, log in |
| User | account | create projects, see own projects and projects shared with them, see usage |
| VIEWER | project | read project, files, own chat history, preview |
| EDITOR | project | everything VIEWER can, plus rename project, change files, chat with the AI, start and stop the preview |
| OWNER | project | everything EDITOR can, plus manage members and delete the project |

Role order: `OWNER > EDITOR > VIEWER`. A check for "EDITOR+" passes for EDITOR and OWNER.

### 1.4 Goals

- G1: A new user goes from signup to a live AI-built preview in under 3 minutes.
- G2: No file the AI writes is lost or saved twice, even when a service restarts mid-reply.
- G3: The whole platform runs on a laptop with one command, both on docker-compose and on a local Kubernetes cluster (kind).
- G4: The code is small enough that the author can explain every file in an interview.

### 1.5 Non-goals

- Exporting projects to GitHub or deploying them to the public internet.
- Real-time co-editing between users (two editors can both work; last write wins per file).
- Backends, databases or server code inside generated projects. Generated apps are frontend-only React.
- Service discovery (Eureka) and a config server. Kubernetes DNS and ConfigMaps/Secrets do these jobs.
- Mobile layouts beyond a usable read-only view.

---

## 2. Glossary

| Term | Meaning |
|---|---|
| Project | A named workspace that holds one generated app's files |
| File tree | The list of paths in a project |
| Chat event | One structured item inside an assistant reply: MESSAGE, TOOL_LOG, FILE_EDIT or THOUGHT |
| Saga | The two-step exchange (request event, response event) that saves one AI-written file |
| Outbox | A table whose rows are published to Kafka by a relay, written in the same transaction as the business change |
| Runner | A container (local) or pod (Kubernetes) that runs one project's Vite dev server |
| Warm pool | Runner pods started in advance, waiting in `status=idle` |
| Route | A Redis entry mapping a preview host name to a runner's `ip:port` |
| Reaper | The job that shuts down previews with no recent traffic |

---

## 3. Principles

These bind every phase. A plan that breaks one MUST say why, and the human must approve it.

- **P1 Simplicity.** The smallest design that meets the spec. No repository/service/controller layering until a file passes about 200 lines. No new dependency without a one-line reason in the PR.
- **P2 Schema-first contracts.** Every HTTP request body, response body and Kafka event has a zod schema in `packages/common`. TypeScript types are inferred from the schemas (`z.infer`) and never written by hand a second time.
- **P3 Service boundaries.** Each service owns its own Postgres database. No service reads or writes another service's tables. Queries between services use HTTP `/internal/*` routes; state changes between intelligence and workspace use Kafka.
- **P4 Security.** Only the gateway verifies JWTs. `/internal/*` routes are reachable only inside the cluster network. Runner code is untrusted and MUST NOT reach core services, databases, Redis, Kafka or the Kubernetes API.
- **P5 Reliability.** Every Kafka consumer is idempotent. A database change that must be paired with an event uses the transactional outbox.
- **P6 Test-first.** Each acceptance criterion gets a test written before the code that makes it pass.
- **P7 Fixed stack.** The stack in §5. Changing it is a spec change.
- **P8 Operability.** Config comes from environment variables, validated at startup. One error shape. Structured logs that carry a request id across services and events.

---

## 4. Architecture

### 4.1 Components

| Component | Kind | Responsibility | Talks to |
|---|---|---|---|
| `apps/web` | React SPA | All UI | gateway (HTTP, SSE); preview iframe → preview-proxy |
| `services/gateway` | Fastify | Public API entry: routing, JWT, rate limit, CORS | account, workspace, intelligence; Redis |
| `services/account` | Fastify | Users, auth, plans, subscriptions, billing | Postgres `account_db` |
| `services/workspace` | Fastify | Projects, members, files, previews; consumes file-save requests | Postgres `workspace_db`, MinIO, Kafka, Redis, Docker or Kubernetes API, account (internal) |
| `services/intelligence` | Fastify | LLM chat, parsing, chat history, usage limits; publishes file-save requests | Postgres `intelligence_db`, Kafka, Redis, OpenRouter, workspace and account (internal) |
| `services/preview-proxy` | Node HTTP | Routes `project-{id}.{PREVIEW_DOMAIN}` to the right runner, including WebSockets | Redis, runners |
| Runner | container / pod | Runs `vite dev` for one project; mirrors files from MinIO | MinIO (read only) |
| Postgres 16 | store | Three databases | |
| Redis 7 | store | Routes, usage counters, caches, locks, rate limits | |
| Redpanda | broker | Kafka API for the file-save saga | |
| MinIO | store | Project files | |
| OpenRouter | external | LLM API | |

### 4.2 Communication rules

- Browser → gateway only, at `/api/*`. The gateway removes the `/api` prefix before forwarding.
- Browser → preview-proxy only through the preview iframe, at `http://project-{id}.{PREVIEW_DOMAIN}`.
- Service → service queries: HTTP to `/internal/*`, base URLs from env. Timeout 5 s, one retry on network errors only.
- intelligence ↔ workspace file saving: Kafka only (from Phase 4; see §17).
- No service calls the gateway.

### 4.3 Core flow, one prompt

1. Browser `POST /api/projects/42/chat` with a bearer token.
2. Gateway verifies the JWT, sets `x-user-id`, forwards to intelligence `POST /projects/42/chat`.
3. Intelligence checks the role (workspace internal), checks usage (Redis + account internal), loads the file tree (workspace internal), and calls the LLM with streaming.
4. While streaming, the tag parser (§10.4) emits chat events. Each event is sent to the browser over SSE. Each FILE_EDIT is written as a PENDING chat event plus an outbox row in one transaction.
5. The outbox relay publishes `file-storage-request` (key `project-42`).
6. Workspace consumes it, saves the file to MinIO and `project_files`, and publishes `file-storage-response`.
7. Intelligence consumes the response and sets the chat event to CONFIRMED or FAILED.
8. The runner's mirror picks up the MinIO change; Vite hot-reloads the preview.

### 4.4 Repository layout

```
/
├─ spec.md                      this file
├─ AGENTS.md                    agent rules (points here)
├─ package.json, pnpm-workspace.yaml, turbo.json, tsconfig.base.json
├─ packages/common/src/
│  ├─ index.ts                                     (browser-safe export: enums, errors, paths, schemas)
│  ├─ server.ts                                    (server-only export: env, auth, logger, http)
│  ├─ errors.ts  env.ts  auth.ts  logger.ts  http.ts
│  ├─ enums.ts  paths.ts
│  ├─ account.ts  workspace.ts  intelligence.ts   (zod schemas per API)
│  └─ events.ts                                    (Kafka event schemas)
├─ services/{gateway,account,workspace,intelligence,preview-proxy}/
│  ├─ src/  (index.ts, env.ts, routes/, db/ where needed)
│  ├─ test/
│  ├─ Dockerfile
│  └─ .env.example
├─ services/workspace/template/   starter app (§11.1)
├─ apps/web/  (Dockerfile, nginx.conf for K8s/prod)
├─ infra/docker-compose.yml, infra/postgres-init.sql
├─ k8s/  (base/, infra/, services/, runner/Dockerfile, kind-config.yaml, kustomization.yaml)
├─ e2e/
└─ .github/workflows/
```

---

## 5. Tech stack

| Concern | Choice |
|---|---|
| Runtime | Node.js 24 LTS, TypeScript 5 strict, ESM (dev: `tsx`; build: `tsc`; `.env`: Node `--env-file-if-exists`, no `dotenv`) |
| Monorepo | pnpm workspaces + Turborepo |
| HTTP services | Fastify 5 + `fastify-type-provider-zod` |
| Validation | zod |
| Database | Postgres 16, `pg` (`node-postgres`), Drizzle ORM + drizzle-kit migrations |
| Auth | `jose` (HS256 JWT), `bcryptjs` |
| LLM | Vercel AI SDK (`ai`) + OpenRouter provider |
| Messaging | Redpanda (Kafka API) + `kafkajs` |
| Object storage | MinIO (`cgr.dev/chainguard/minio` + `cgr.dev/chainguard/minio-client` pinned by digest; official images removed from Docker Hub/Quay) + `@aws-sdk/client-s3` |
| Cache, routes, locks | Redis 7 + `ioredis` |
| Gateway proxying | `@fastify/reply-from`, `@fastify/rate-limit`, `@fastify/cors` |
| Preview proxy | `http-proxy` + `ioredis` |
| Local runners | `dockerode` |
| Kubernetes runners | `@kubernetes/client-node` |
| Logging | `pino` (Fastify's logger) |
| Web | React 18, Vite 5, Tailwind 3, TanStack Query 5, React Router 6, `@monaco-editor/react` |
| Tests | Vitest, Testcontainers for Node, Supertest-style `fastify.inject` |
| Payments | Razorpay (test mode) behind a `PaymentProcessor` interface |
| Cluster | kind + ingress-nginx, kustomize |
| CI | GitHub Actions, images to GHCR |

Exact library versions are pinned in `package.json` at Phase 0 and changed only on purpose.

---

## 6. Cross-cutting conventions

### 6.1 Configuration

- Each service reads env vars through a zod schema in `src/env.ts`, using `loadEnv(schema)` from `packages/common`.
- A missing or invalid variable stops the process with exit code 1 and a message naming the variable.
- Each service has a `.env.example` listing every variable with a safe local value.

Common variables: `PORT`, `LOG_LEVEL`, `NODE_ENV`, `DATABASE_URL`, `REDIS_URL`, `KAFKA_BROKERS`, `S3_ENDPOINT`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_BUCKET` (= `projects`), `RUNNER_S3_ENDPOINT`, `RUNNER_S3_ACCESS_KEY`, `RUNNER_S3_SECRET_KEY`, `JWT_SECRET` (gateway and account only; validated as at least 32 characters), `ACCOUNT_URL`, `WORKSPACE_URL`, `INTELLIGENCE_URL`, `WEB_ORIGIN`, `PREVIEW_DOMAIN`, `RUNNER` (`docker` | `kubernetes`), `DOCKER_NETWORK`, `VITE_HMR_CLIENT_PORT`, `OPENROUTER_API_KEY`, `MODEL`, `LLM_MOCK_SCRIPT` (optional, intelligence only; intelligence MUST exit 1 on startup if set while `NODE_ENV=production`), `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` (Phase 8).

### 6.2 Error shape

Every error response from every service and the gateway:

```json
{ "status": 404, "error": "PROJECT_NOT_FOUND", "message": "Project 42 not found" }
```

- `error` is an UPPER_SNAKE code from the list in §8.5.
- zod validation failures return 400 `VALIDATION_FAILED`, with the first issue's path and message in `message`.
- Unknown errors return 500 `INTERNAL` and are logged with the stack. The stack is never sent to the client.

### 6.3 Identity between services

- The gateway sets `x-user-id` (decimal user id) on every authenticated request and deletes any value the client sent.
- Services read it with the auth plugin from `packages/common` into `request.userId`. A non-public route without it returns 401 `UNAUTHENTICATED`.
- `/internal/*` routes take no `x-user-id`. They trust the caller because they are not exposed (§15).

### 6.4 Request ids and logs

- The gateway sets `x-request-id` (UUID v4) when absent and forwards it. Services log it on every line and pass it on in every internal HTTP call and as the Kafka header `request-id`.
- Logs are JSON (pino). Never log passwords, tokens, API keys or file contents.

### 6.5 Identifiers and time

- Database ids are `bigint` identity columns, sent as JSON numbers. Saga ids are UUID v4.
- Timestamps are `timestamptz` in UTC, sent as ISO 8601 strings.
- The daily usage window uses the `Asia/Kolkata` time zone.

### 6.6 Paths

A project file path is valid when it:
- is 1 to 200 characters, after removing one leading `/`;
- uses only letters, digits, `.`, `_`, `-`, `/`, `@` and spaces;
- has no empty segment, no `.` or `..` segment, and no backslash;
- does not start with `node_modules/` or `.git/`, and is not `.env` or `.env.*`.

The function `normalizePath(input): string` in `packages/common` applies these rules and throws `INVALID_PATH` (400) otherwise. Every route and consumer that takes a path uses it.

---

## 7. Data model

All tables are created with drizzle-kit migrations in the owning service. `created_at` and `updated_at` default to `now()`.

### 7.1 `account_db`

**users**

| Column | Type | Rules |
|---|---|---|
| id | bigint identity | PK |
| email | text | unique, stored lower-case |
| name | text | 1 to 60 chars |
| password_hash | text | bcrypt, cost 10 |
| created_at | timestamptz | |

**plans**

| Column | Type | Rules |
|---|---|---|
| id | int identity | PK |
| code | text | unique: `FREE`, `PRO` |
| name | text | |
| daily_token_limit | int | FREE 50,000; PRO 500,000 |
| max_projects | int | FREE 3; PRO 25 |
| price_inr | int | FREE 0; PRO 499 per month |

Both plans are seeded by a migration.

**subscriptions**

| Column | Type | Rules |
|---|---|---|
| id | bigint identity | PK |
| user_id | bigint | FK users, unique (one current subscription per user) |
| plan_id | int | FK plans |
| status | enum `ACTIVE`, `CANCELED`, `PAST_DUE` | |
| current_period_end | timestamptz | null for FREE |
| provider_subscription_id | text | null for FREE |
| created_at, updated_at | timestamptz | |

**billing_events** (Phase 8)

| Column | Type | Rules |
|---|---|---|
| id | text | PK, the provider's event id |
| type | text | |
| received_at | timestamptz | |

### 7.2 `workspace_db`

**projects**

| Column | Type | Rules |
|---|---|---|
| id | bigint identity | PK |
| name | text | 1 to 80 chars |
| owner_id | bigint | |
| created_at, updated_at | timestamptz | |
| deleted_at | timestamptz | null unless soft-deleted |

**project_members**

| Column | Type | Rules |
|---|---|---|
| project_id | bigint | FK projects |
| user_id | bigint | |
| role | enum `OWNER`, `EDITOR`, `VIEWER` | exactly one OWNER per project |
| created_at | timestamptz | |
| | | PK (project_id, user_id) |

**project_files**

| Column | Type | Rules |
|---|---|---|
| project_id | bigint | FK projects |
| path | text | normalised (§6.6) |
| size_bytes | int | |
| updated_by | bigint | user id; for AI saves, the user who sent the prompt |
| updated_at | timestamptz | |
| | | PK (project_id, path) |

**processed_events**

| Column | Type | Rules |
|---|---|---|
| saga_id | uuid | PK |
| success | boolean | the outcome that was acknowledged |
| error | text | null on success |
| processed_at | timestamptz | |

**previews**

| Column | Type | Rules |
|---|---|---|
| project_id | bigint | PK, FK projects |
| status | enum `STARTING`, `RUNNING`, `FAILED`, `STOPPED` | |
| runner_id | text | container id or pod name |
| url | text | |
| last_error | text | |
| updated_at | timestamptz | |

### 7.3 `intelligence_db`

**chat_sessions**: `project_id` bigint, `user_id` bigint, `created_at`; PK (project_id, user_id).

**chat_messages**

| Column | Type | Rules |
|---|---|---|
| id | bigint identity | PK |
| project_id, user_id | bigint | FK chat_sessions |
| role | enum `USER`, `ASSISTANT` | |
| content | text | USER: the prompt. ASSISTANT: `""` while STREAMING, updated to the full raw reply text (or partial text on FAILED) when the stream ends |
| status | enum `STREAMING`, `COMPLETE`, `FAILED` | USER rows are always COMPLETE |
| prompt_tokens, completion_tokens | int | ASSISTANT only, null until COMPLETE |
| first_token_ms | int | ASSISTANT only |
| created_at | timestamptz | |

The `chat_sessions` row for `(project_id, user_id)` is upserted (`ON CONFLICT DO NOTHING`) before inserting `chat_messages`.

**chat_events**

| Column | Type | Rules |
|---|---|---|
| id | bigint identity | PK |
| message_id | bigint | FK chat_messages (ASSISTANT) |
| seq | int | 0, 1, 2… in reply order; unique (message_id, seq) |
| type | enum `THOUGHT`, `MESSAGE`, `TOOL_LOG`, `FILE_EDIT` | |
| status | enum `PENDING`, `CONFIRMED`, `FAILED` | non-FILE_EDIT events are CONFIRMED |
| file_path | text | FILE_EDIT only |
| content | text | file content, message markdown, or tool note |
| metadata | jsonb | TOOL_LOG: `{ paths: string[] }`; MESSAGE: `{ phase }` |
| saga_id | uuid | FILE_EDIT only, unique |
| error | text | FILE_EDIT when FAILED |
| created_at, updated_at | timestamptz | |

When the stream completes normally, a THOUGHT event is inserted with `seq = 0` and content `Thought for {n}s` (`n = Math.floor(first_token_ms / 1000)`) and emitted as an SSE `event` before `done`; streamed events start at `seq = 1`. On provider failure before the first token, no THOUGHT event is created.

**outbox**

| Column | Type | Rules |
|---|---|---|
| id | bigint identity | PK |
| topic | text | |
| key | text | |
| payload | jsonb | validated against the event schema before insert |
| headers | jsonb | includes `request-id` |
| created_at | timestamptz | |
| sent_at | timestamptz | null until published |

### 7.4 Object storage

- Bucket `projects`. Object key `{projectId}/{path}`. Content type `text/plain; charset=utf-8`.
- `project_files` is the index of which objects exist. Listing the bucket is never used to build a tree.
- Soft-deleted projects keep their objects.

### 7.5 Redis keys

| Key | Value | TTL | Owner |
|---|---|---|---|
| `route:{host}` | `ip:port` | 6 h | workspace writes, proxy reads |
| `lastseen:{host}` | epoch ms | 1 h | proxy writes, reaper reads |
| `usage:{userId}:{YYYY-MM-DD}` | integer tokens | 48 h | intelligence |
| `plan:{userId}` | JSON plan limits | 5 min | intelligence and workspace cache |
| `claim:pod:{podName}` | project id | 60 s | workspace (Kubernetes runner) |
| `rl:*` | rate-limit counters | plugin | gateway |

`{host}` is the host name without the port, for example `project-42.localhost`.

---

## 8. HTTP API

### 8.1 Public routes (through the gateway)

The browser calls `/api/...`; services receive the path without `/api`. "Role" means the minimum project role; "Auth" means a valid session only.

**Account**

| Method and path | Access | Request | Success |
|---|---|---|---|
| POST /auth/signup | public | `{ email, name, password }` (password 8 to 72 chars) | 201 `{ token, user: { id, email, name } }` |
| POST /auth/login | public | `{ email, password }` | 200 `{ token, user }` |
| GET /auth/me | Auth | | 200 `{ user, plan: { code, name, dailyTokenLimit, maxProjects }, subscription: { status, currentPeriodEnd } }` |
| GET /billing/plans | public | | 200 `[{ code, name, priceInr, dailyTokenLimit, maxProjects }]` |
| POST /billing/checkout | Auth | `{ planCode: "PRO" }` | 200 `{ provider: "razorpay", subscriptionId, keyId }` |
| POST /billing/webhook | public, signed | provider payload | 200 |
| POST /billing/cancel | Auth | | 200 `{ status, currentPeriodEnd }` |

**Workspace**

| Method and path | Access | Request | Success |
|---|---|---|---|
| POST /projects | Auth | `{ name }` | 201 `Project` |
| GET /projects | Auth | | 200 `Project[]` (owned and shared, not deleted, newest `updatedAt` first) |
| GET /projects/:id | VIEWER | | 200 `Project` |
| PATCH /projects/:id | EDITOR | `{ name }` | 200 `Project` |
| DELETE /projects/:id | OWNER | | 204 |
| GET /projects/:id/members | VIEWER | | 200 `[{ userId, name, email, role }]` |
| POST /projects/:id/members | OWNER | `{ email, role: "EDITOR" \| "VIEWER" }` | 201 `Member` |
| PATCH /projects/:id/members/:userId | OWNER | `{ role: "EDITOR" \| "VIEWER" }` | 200 `Member` |
| DELETE /projects/:id/members/:userId | OWNER | | 204 |
| GET /projects/:id/files | VIEWER | | 200 `TreeNode[]` |
| GET /projects/:id/files/content?path= | VIEWER | | 200 `{ path, content }` |
| PUT /projects/:id/files/content | EDITOR | `{ path, content }` | 200 `{ path, sizeBytes, updatedAt }` |
| DELETE /projects/:id/files/content?path= | EDITOR | | 204 |
| POST /projects/:id/preview | EDITOR | | 202 `Preview` |
| GET /projects/:id/preview | VIEWER | | 200 `Preview` |
| DELETE /projects/:id/preview | EDITOR | | 204 |

`Project = { id, name, ownerId, role, createdAt, updatedAt }` where `role` is the caller's role.
`Member = { userId, name, email, role }`.
`TreeNode = { name, path, type: "file" | "dir", children?: TreeNode[] }`, directories first, then files, each sorted by name in plain code-unit order; directory `path` has no trailing slash.
`Preview = { status: "STOPPED" | "STARTING" | "RUNNING" | "FAILED", url: string | null, lastError: string | null }`. `GET /projects/:id/preview` returns `{ status: "STOPPED", url: null, lastError: null }` when no `previews` row exists.
`PATCH`/`DELETE /projects/:id/members/:userId` for a non-member returns 404 `USER_NOT_FOUND`; `DELETE /projects/:id/files/content` for a missing path returns 404 `FILE_NOT_FOUND`.

**Intelligence**

| Method and path | Access | Request | Success |
|---|---|---|---|
| POST /projects/:id/chat | EDITOR | `{ message }` (1 to 4,000 chars) | 200 `text/event-stream` (§10.5) |
| GET /projects/:id/chat | VIEWER | | 200 `{ messages: ChatMessage[] }` (the caller's own history, oldest first) |
| GET /usage/today | Auth | | 200 `{ used, limit, resetsAt }` |

`ChatMessage = { id, role, content, status, createdAt, events: ChatEvent[] }`; for USER messages `events` is empty.
`ChatEvent = { id, seq, type, status, filePath: string | null, content, metadata: Record<string, unknown> | null, error: string | null }`.

### 8.2 Gateway routing

| Prefix (after `/api`) | Upstream |
|---|---|
| `/auth/*`, `/billing/*` | account |
| `/projects/:id/chat` and `/usage/*` | intelligence |
| `/projects/*` (everything else) | workspace |
| `/internal/*` | never forwarded: 404 |

Public without a token: `POST /auth/signup`, `POST /auth/login`, `GET /billing/plans`, `POST /billing/webhook`. Everything else needs `Authorization: Bearer <jwt>`.

Gateway uses one catch-all `/api/*` route with `@fastify/reply-from` that picks the upstream from the table above and strips `/api`, enables `trustProxy: true`, configures `@fastify/rate-limit` `errorResponseBuilder` to emit `§6.2` `RATE_LIMITED`, and sets 300 s `headersTimeout`/`bodyTimeout` on chat routes.

### 8.3 Internal routes

| Service | Method and path | Response |
|---|---|---|
| account | GET /internal/users/:id/plan | `{ planCode, dailyTokenLimit, maxProjects }` |
| account | GET /internal/users/lookup?email= | `{ id, name, email }` or 404 `USER_NOT_FOUND` |
| account | GET /internal/users?ids=1,2,3 | `[{ id, name, email }]` (missing ids skipped; empty, malformed, or >100 ids → 400 `VALIDATION_FAILED`) |
| workspace | GET /internal/projects/:id/role?userId= | `{ role: Role \| null }` (null when not a member or project deleted) |
| workspace | GET /internal/projects/:id/tree | `{ paths: string[] }` sorted |
| workspace | GET /internal/projects/:id/file?path= | `{ path, content }` or 404 `FILE_NOT_FOUND` |
| workspace | PUT /internal/projects/:id/file | body `{ path, content, userId }`; 200 `{ path, sizeBytes, updatedAt }`; Phase 3 only, removed in Phase 4 |

### 8.4 Authorization

- A route with a project role checks it through one helper per service: `requireRole(projectId, userId, minRole)`. In workspace it reads `project_members`; in intelligence it calls workspace `/internal/projects/:id/role`.
- Not a member, or the project is soft-deleted → 404 `PROJECT_NOT_FOUND` (do not reveal that it exists).
- A member below the required role → 403 `FORBIDDEN`.

### 8.5 Error codes

| Code | Status | When |
|---|---|---|
| VALIDATION_FAILED | 400 | zod rejected the request |
| INVALID_PATH | 400 | §6.6 |
| FILE_TOO_LARGE | 413 | content over 200 KB |
| UNAUTHENTICATED | 401 | missing, invalid or expired token |
| INVALID_CREDENTIALS | 401 | wrong email or password (same message for both) |
| FORBIDDEN | 403 | role too low |
| PROJECT_LIMIT_REACHED | 403 | plan's max_projects reached |
| PROJECT_NOT_FOUND, FILE_NOT_FOUND, USER_NOT_FOUND | 404 | |
| NOT_FOUND | 404 | unknown route, or `/internal/*` at the gateway |
| EMAIL_TAKEN | 409 | signup with an existing email |
| ALREADY_MEMBER | 409 | invite of an existing member |
| CANNOT_CHANGE_OWNER | 409 | change or remove the OWNER member |
| USAGE_LIMIT_REACHED | 429 | daily tokens used up; message includes the reset time |
| RATE_LIMITED | 429 | gateway rate limit |
| NO_RUNNER_CAPACITY | 503 | no idle runner |
| UPSTREAM_UNAVAILABLE | 502 | an internal call or the LLM provider failed |
| INTERNAL | 500 | anything else |

---

## 9. Events (Kafka)

### 9.1 Topics

| Topic | Key | Partitions | Producer | Consumer group |
|---|---|---|---|---|
| `file-storage-request` | `project-{projectId}` | 6 | intelligence (outbox relay) | `workspace-file-writer` |
| `file-storage-response` | `project-{projectId}` | 6 | workspace | `intelligence-saga` |

Keying by project keeps one project's files in the order the AI wrote them. Delivery is at least once; consumers are idempotent.

### 9.2 Schemas (`packages/common/src/events.ts`)

```ts
FileStorageRequest = {
  sagaId: string (uuid), projectId: number, path: string, content: string,
  userId: number, createdAt: string (ISO)
}
FileStorageResponse = {
  sagaId: string (uuid), projectId: number, success: boolean, error?: string
}
```

Headers: `request-id`. Consumers MUST parse with the schema; an invalid message is logged and skipped (committed), never retried forever.

### 9.3 Saga rules

1. Intelligence writes the FILE_EDIT chat event (PENDING, new `saga_id`) and the outbox row in one transaction.
2. The relay polls every 500 ms for `sent_at IS NULL` rows ordered by `id`, publishes them, and sets `sent_at`. A publish failure leaves the row for the next poll.
3. Workspace, per message: first query `processed_events` by `saga_id`; if present, re-send the stored outcome and return. Otherwise validate (§6.6, 200 KB limit) and upload to MinIO (when valid), then in one DB transaction upsert `project_files` (on success) and `INSERT INTO processed_events ... ON CONFLICT (saga_id) DO NOTHING RETURNING` (if conflict, roll back and re-send the existing row). After commit, publish the response.
4. Intelligence, per response: update the chat event only while it is PENDING (`CONFIRMED` on success; `FAILED` with `error` otherwise).
5. Sweeper (intelligence, every 30 s): FILE_EDIT events PENDING for more than 2 minutes become FAILED with error `TIMEOUT`.

---

## 10. AI generation

### 10.1 Model call

- Vercel AI SDK `streamText`, OpenRouter provider, model id from `MODEL`.
- Max 5 steps (tool round trips), max 16,000 output tokens, temperature 0.2.
- Messages: the system prompt (§10.2), then the last 10 completed messages (`USER` and `COMPLETE` `ASSISTANT` rows) of this user's chat in this project (oldest first), then the new prompt.

### 10.2 System prompt contract

The prompt lives in `services/intelligence/src/prompt.ts`. It MUST tell the model:

- Stack of the generated app: React 18, TypeScript, Vite 5, Tailwind 3. No backend, no new npm packages except `lucide-react` and `react-router-dom`, which the template already includes.
- The project's current file tree, appended as `---- FILE_TREE ----` followed by one path per line.
- To read a file with the `read_files` tool before changing it.
- To answer using only `<message>` and `<file>` tags, in this order: a `<message phase="start">`, a `<message phase="planning">` naming the files it will write, the `<file>` blocks, and a final `<message phase="completed">`.
- To output each file's complete content once, with no placeholders, no "rest unchanged" comments, and no markdown fences inside `<file>`.

### 10.3 Tags and tool events

| Tag | Attributes | Becomes |
|---|---|---|
| `<message phase="start \| planning \| completed">…</message>` | phase | MESSAGE event, content = inner markdown |
| `<file path="src/App.tsx">…</file>` | path | `file_start` SSE on opening tag; FILE_EDIT event on closing tag |

`TOOL_LOG` events (`metadata: { paths }`, `content: "Read {n} files"`) are created and stored when the `read_files` tool executes, not from tags. Prose reaches the browser only as `MESSAGE` events; any text outside tags is ignored and not streamed.

### 10.4 Streaming parser

- `createTagParser(onEvent, onFileStart?)` returns `push(chunk)` and `end()`. It keeps a buffer, calls `onFileStart(path)` as soon as a complete `<file path="…">` opening tag is parsed (unless the path is invalid per §6.6 or it is past the 20th `<file>` in the reply; those only produce the FAILED `FILE_EDIT` event), and emits an event for each complete `<message|file …>…</…>` block, removing it from the buffer.
- It works no matter where chunks are split (inside a tag name, an attribute or the content).
- File content: remove exactly one leading and one trailing newline; keep all other whitespace.
- A `<file>` with an invalid path (§6.6), over 200 KB, or past the 20th file in one reply becomes a FILE_EDIT event with status FAILED and an error, and is never sent for saving.
- `end()` drops an unfinished block and logs a warning.
- The same path twice in one reply: both are saved in order, so the later version wins.

### 10.5 SSE stream

Response headers: `Content-Type: text/event-stream`, `Cache-Control: no-cache`, `X-Accel-Buffering: no`. Each event is one `data: <json>\n\n` line:

| type | Fields | When |
|---|---|---|
| `start` | `messageId` | right after the assistant message row is created |
| `file_start` | `path` | when a valid `<file>` opening tag (within the 20-file limit) is parsed |
| `event` | `ChatEvent` | each parsed, tool-created, or end-of-stream (`THOUGHT`) event, after it is stored |
| `done` | `messageId`, `usage: { promptTokens, completionTokens }` | stream finished and saved |
| `error` | `code`, `message` | anything fails after the stream started |

Before the stream starts, errors are normal JSON error responses (§6.2).

### 10.6 Usage limits

- Before calling the model: read `usage:{userId}:{today}` and the plan limit (`plan:{userId}` cache, else account internal). If used ≥ limit, return 429 `USAGE_LIMIT_REACHED` with the reset time (next midnight Asia/Kolkata).
- When the stream ends: `INCRBY` the key by prompt + completion tokens and set a 48 h TTL. A single reply may take the user over the limit; the next request is refused.

---

## 11. Preview system

### 11.1 Starter template

`services/workspace/template/` is copied into every new project through `saveFile`:

`package.json` (vite 5, react 18, react-dom 18, typescript 5, tailwindcss 3, postcss, autoprefixer, @vitejs/plugin-react, lucide-react, react-router-dom), `index.html`, `vite.config.ts` (server.host `true`, port 5173, strictPort, `hmr.clientPort` from `VITE_HMR_CLIENT_PORT`, default 80), `tsconfig.json`, `tailwind.config.js`, `postcss.config.js`, `src/main.tsx`, `src/App.tsx` (a centered "Start building with Forge" page), `src/index.css`.

On its own, `npm install && npm run dev` MUST work and show that page.

### 11.2 Runner interface

```ts
interface PreviewRunner {
  start(projectId: number): Promise<{ runnerId: string; target: string }>; // target = "ip:port"
  stop(projectId: number): Promise<void>;
  isAlive(projectId: number): Promise<boolean>;
}
```

`RUNNER=docker` selects `DockerRunner`; `RUNNER=kubernetes` selects `KubernetesRunner`. Route handlers know only the interface.

### 11.3 Lifecycle

1. `POST /projects/:id/preview`: if the preview is RUNNING and `isAlive`, refresh the route TTL and return it. If STARTING, return it. Otherwise set STARTING, return 202, and start in the background.
2. Start: the runner gets the files and starts Vite. Readiness = `GET http://{target}/` returns any HTTP status, polled every 2 s for up to 90 s. Abort early and set FAILED if the runner process/container exits.
3. Ready: re-check that the preview is still STARTING (and the project is not deleted); if STOPPED or deleted, stop the runner and discard. Otherwise write `route:project-{id}.{PREVIEW_DOMAIN without its port}` → target (6 h TTL), `SET lastseen:{host} {now}` with a 1 h TTL, and set RUNNING with `url = http://project-{id}.{PREVIEW_DOMAIN}`.
4. Not ready in 90 s, or a start error: set FAILED with `last_error`, stop the runner.
5. `DELETE`: stop the runner, delete the route, set STOPPED.
6. Reaper (workspace, every 5 min): for each RUNNING preview whose `lastseen` is missing or older than 30 min, stop it and set STOPPED (applies to both Docker and Kubernetes runners).

### 11.4 Docker runner (local)

- `node:24-alpine` container named `forge-preview-{projectId}` on `DOCKER_NETWORK`, plus a `cgr.dev/chainguard/minio-client` (or `cgr.dev/chainguard/minio` when `/bin/sh` is needed) sidecar pinned by digest sharing two volumes: `/app` and `/sync`.
- The sidecar runs `mc mirror --exclude "node_modules/*"` once, writes `/sync/ready`, then runs `mc mirror --watch --remove --exclude "node_modules/*"` from `projects/{projectId}/` into `/app`.
- The runner waits for `/sync/ready`, then runs `npm install` and `npm run dev -- --host 0.0.0.0 --port 5173`.
- Target = the container's IP on `DOCKER_NETWORK`, port 5173. `stop()` removes both containers and the shared volumes.

### 11.5 Kubernetes runner

- Warm pool: a Deployment `runner-pool` in namespace `forge-previews`, 3 replicas, label `status=idle`. Each pod has a `runner` container built from `k8s/runner/Dockerfile` (`node:24-alpine` with the template's dependencies preinstalled in `/node-cache`, `sleep infinity`, limits 1 GiB / 500m), a `syncer` container (`cgr.dev/chainguard/minio` / `cgr.dev/chainguard/minio-client` pinned by digest, `sleep infinity`), two shared `emptyDir` volumes at `/app` and `/sync`, and `automountServiceAccountToken: false`.
- Claim: list pods with `status=idle`, filtered to `status.phase === "Running"`, Ready, and no `deletionTimestamp`; for each, try `SET claim:pod:{name} {projectId} NX EX 60`; the first success wins. Then patch labels to `status=busy, project-id={id}`. Removing `status=idle` takes the pod out of the Deployment's selector, so the Deployment starts a replacement. No idle pod → 503 `NO_RUNNER_CAPACITY`.
- Start: `exec` in `syncer` runs initial `mc mirror --exclude "node_modules/*"` to completion, writes `/sync/ready`, then runs `mc mirror --watch --remove --exclude "node_modules/*"` in the background. `exec` in `runner` waits for `/sync/ready`, copies `/node-cache/node_modules`, runs `npm install`, and starts `npm run dev` in the background.
- Target = pod IP, port 5173.
- Stop: delete the pod.

### 11.6 Preview proxy

- Reads the `Host` header, drops the port, looks up `route:{host}`.
- Not found → 404 page "Preview not running".
- Found → proxy HTTP and WebSocket upgrades to the target. On connection errors for HTTP GET requests, retry up to 3 times (500 ms apart), then serve a "Starting…" HTML page that reloads every 5 s; on WebSocket upgrade connection errors, close the socket with 503.
- On every request, `SET lastseen:{host} {now}` with a 1 h TTL.
- It runs in the core namespace but only reads Redis and connects to runner targets.

---

## 12. Web app

| Route | Page |
|---|---|
| `/login`, `/signup` | Forms with inline validation errors from the API |
| `/projects` | Project list (name, your role, updated time), create dialog, rename, delete (OWNER), members dialog (OWNER manages; others see the list), usage bar (`used / limit` today) |
| `/projects/:id` | Editor |

Editor layout: chat panel on the left (about 35% width); on the right, tabs **Preview** and **Code**.

- **Chat:** history loads on open. Sending a prompt disables the input until `done` or `error`. Prose arrives as `MESSAGE` events (rendered as markdown) and `file_start` shows the active file being written; each `event` renders as a card: MESSAGE as markdown, TOOL_LOG as "Read 2 files" with the paths, FILE_EDIT as the path plus a status badge (pending spinner, saved tick, failed with the error on hover), THOUGHT as small grey text.
- **Status updates:** while any FILE_EDIT is PENDING, poll `GET /projects/:id/chat` every 2 s and update badges. Stop when none are pending.
- **Code tab:** file tree plus Monaco. Saving (button or Ctrl/Cmd+S) calls PUT. The tree and an open file refresh when a FILE_EDIT for that path becomes CONFIRMED. VIEWERs get a read-only editor.
- **Preview tab:** "Start preview" button when STOPPED or FAILED (shows `lastError`); a spinner while STARTING (poll every 2 s); an iframe of `url` when RUNNING, with Reload and Open-in-new-tab buttons.
- **Session:** token in `localStorage`; any 401 clears it and redirects to `/login?next=...`.
- **Roles:** controls the user's role can't use are hidden, not just disabled.

---

## 13. Functional requirements

Each requirement lists its acceptance criteria (AC). Each AC needs a test unless marked *(manual)*.

### 13.1 Foundation (FND)

- **FND-1 Monorepo.** `pnpm install`, `pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm test` work from a clean clone. AC: all five commands succeed locally from a clean clone (and in CI once CI-1 is added in Phase 7).
- **FND-2 Local infrastructure.** `pnpm infra:up` starts Postgres (with `account_db`, `workspace_db`, `intelligence_db`), Redis, Redpanda + Console (8080), MinIO + console, and a MinIO init job that creates bucket `projects` plus a `runner` user with MinIO's built-in `readonly` policy matching `RUNNER_S3_*`, all with health checks. `pnpm infra:down` stops them. AC *(manual)*: Redpanda Console opens; `mc ls` shows the `projects` bucket and `mc admin user info` shows the `runner` user with `readonly` policy.
- **FND-3 Health.** Every service has `GET /health` → 200 `{ status: "ok", service, checks: { [dependency]: "ok" | "fail" } }` (returning 503 when a dependency check fails; gateway checks Redis only) and `GET /livez` → 200 `{ status: "ok", service }`. AC: test with a stopped dependency gives 503 on `/health` and 200 on `/livez`.
- **FND-4 Error shape.** All HTTP API services (gateway, account, workspace, intelligence) use the shared error handler (§6.2). AC: an invalid body returns 400 `VALIDATION_FAILED` in the shared shape; an unknown route returns 404 `NOT_FOUND`.
- **FND-5 Config.** Services use `loadEnv` (§6.1). AC: a missing `DATABASE_URL` exits 1 with a message naming it.
- **FND-6 Dev mode.** `pnpm dev` runs every service and the web app in watch mode with their `.env` files. AC *(manual)*: editing a service restarts only that service.

### 13.2 Accounts (AUTH)

- **AUTH-1 Signup.** Creates the user and an ACTIVE FREE subscription in one transaction, returns a token. AC: 201 with token; duplicate email (any case) → 409 `EMAIL_TAKEN`; password under 8 chars → 400.
- **AUTH-2 Login.** AC: correct credentials → 200 with token; wrong password and unknown email both → 401 `INVALID_CREDENTIALS` with identical bodies.
- **AUTH-3 Tokens.** HS256, claims `{ sub, email }`, 7-day expiry, signed with `JWT_SECRET`. AC: a token with a bad signature or past `exp` is rejected by the gateway.
- **AUTH-4 Profile.** `GET /auth/me` returns user, plan and subscription. AC: matches §8.1.
- **AUTH-5 Plans.** FREE and PRO seeded with §7.1 values. AC: migration test reads both.
- **AUTH-6 Password safety.** `bcryptjs` cost 10 (pure JS, same API and hash format as `bcrypt`); the hash never leaves the service; passwords never appear in logs. AC: a log capture during signup contains no password.
- **AUTH-7 Internal user routes.** Plan, lookup by email, and batch by ids (§8.3). AC: lookup of an unknown email → 404 `USER_NOT_FOUND`.

### 13.3 Gateway (GW)

- **GW-1 Routing** per §8.2, stripping `/api`. AC: one test per upstream prefix.
- **GW-2 JWT check** on every non-public route. AC: no token → 401; valid token → forwarded.
- **GW-3 Identity header.** Removes any client `x-user-id` and sets it from `sub`. AC: a request with a forged header reaches the upstream with the token's user id.
- **GW-4 Internal blocked.** AC: `/api/internal/anything` → 404.
- **GW-5 Streaming.** SSE responses pass through unbuffered and uncompressed; chat routes have a 300 s (`headersTimeout`/`bodyTimeout`) timeout. AC: against a real listening gateway/upstream server (not `fastify.inject`), a test upstream sending 3 chunks 200 ms apart arrives at the client as 3 separate chunks.
- **GW-6 Rate limit.** 120 requests per minute per IP across `/api/*` (10 per minute for `POST /api/auth/signup` and `POST /api/auth/login` in a separate Redis key bucket; `/health` and `/livez` exempt), Redis store, `trustProxy: true`, returning the §6.2 `RATE_LIMITED` body. AC: the 121st request in a minute → 429 `RATE_LIMITED` in §6.2 shape (and 11th `POST /api/auth/login` → 429 `RATE_LIMITED`).
- **GW-7 CORS** for `WEB_ORIGIN` only. AC: another origin gets no CORS headers.
- **GW-8 Request id** set when missing and forwarded (§6.4). AC: upstream receives `x-request-id`.

### 13.4 Projects (PRJ)

- **PRJ-1 CRUD** per §8.1. Creating a project adds the OWNER member row and seeds the template (FILE-4) in the same request. AC: create → list shows it with role OWNER.
- **PRJ-2 Role matrix** per §1.3 and §8.4. AC: a table-driven test of every route × role (VIEWER, EDITOR, OWNER, non-member).
- **PRJ-3 Members.** Invite by email (account lookup), change role, remove. The OWNER row can't be changed or removed. AC: invite unknown email → 404 `USER_NOT_FOUND`; invite existing member → 409 `ALREADY_MEMBER`; change OWNER → 409 `CANNOT_CHANGE_OWNER`; member list includes names and emails.
- **PRJ-4 Plan limit.** Owned, non-deleted projects ≤ `maxProjects`. AC: a FREE user's 4th project → 403 `PROJECT_LIMIT_REACHED`.
- **PRJ-5 Soft delete.** Sets `deleted_at` (and stops any active preview once Phase 5 is built). AC: the project disappears from every member's list and its routes return 404; its rows and objects still exist.

### 13.5 Files (FILE)

- **FILE-1 Tree** per §8.1 `TreeNode` ordering. AC: nested folders render in the right order.
- **FILE-2 Read, write, delete** files. Write = put object, then upsert `project_files`, then touch `projects.updated_at`. Delete = delete object, remove `project_files`, then touch `projects.updated_at`. AC: a written file appears in the tree and in MinIO; delete removes both.
- **FILE-3 Path rules** (§6.6) and the 200 KB limit. AC: `../x`, `//etc/passwd` after normalising, `a//b`, `node_modules/x`, `.env`, `.env.local` → 400 `INVALID_PATH`; `/src/App.tsx` normalises to `src/App.tsx`; 201 KB (over 204,800 bytes) → 413.
- **FILE-4 Template seeding** (§11.1). AC *(manual + test)*: test checks all template paths exist after create; manually, the files run with `npm run dev`.
- **FILE-5 Internal file routes** (§8.3). AC: tree and file routes return what PUT stored.

### 13.6 AI chat (AI)

- **AI-1 Chat endpoint.** EDITOR+ only; message 1 to 4,000 chars. AC: VIEWER → 403; non-member → 404.
- **AI-2 Context and tool.** File tree in the system prompt; `read_files({ paths })` returns the contents of up to 10 files per call, each wrapped as `--- FILE: path ---\n...\n--- END FILE ---`; unknown paths return `(file not found)` for that path. AC: with a mock model that calls `read_files(["src/App.tsx"])`, the tool result contains the template's App.tsx.
- **AI-3 Output protocol.** System prompt per §10.2. AC: snapshot test of the prompt builder.
- **AI-4 Streaming parser** per §10.4. AC: unit tests with the same reply split into 1-character chunks, random chunks, and one chunk give identical events; invalid path → FAILED event; 21st file → FAILED.
- **AI-5 Early hand-off.** Each FILE_EDIT is stored and handed for saving as soon as its closing tag is parsed. AC: with a mock model that waits 1 s after the first `</file>`, the save request exists before `done`.
- **AI-6 SSE format** per §10.5. AC: a client test reads `start`, at least one `event` (and `file_start` when a `<file>` is opened), then `done`.
- **AI-7 Provider failure.** An LLM error mid-stream sends `error` (`UPSTREAM_UNAVAILABLE`), marks the assistant message FAILED, and keeps events already stored. AC: a mock model that throws after one file.

### 13.7 Chat history (HIST)

- **HIST-1 Persistence.** USER message and ASSISTANT message (status STREAMING) are created before the model call; events are stored as parsed; at the end the ASSISTANT content, tokens and status are set and the THOUGHT event is added. AC: after a reply, rows match §7.3, with the real reply text as content.
- **HIST-2 History endpoint** returns the caller's messages with events ordered by `seq`. AC: two users in one project see only their own chats.
- **HIST-3 Model memory.** The last 10 messages are sent to the model (§10.1). AC: with a mock model, the second prompt's request includes the first prompt and reply.

### 13.8 Usage (USE)

- **USE-1 Daily limit** per §10.6. AC: with the limit set to 1,000 and usage at 1,000, the request → 429 `USAGE_LIMIT_REACHED` whose `message` contains the ISO reset timestamp; with a fake clock moved to the next IST day, the request is allowed.
- **USE-2 Usage endpoint.** AC: returns `{ used, limit, resetsAt }` matching Redis and the plan.

### 13.9 File-save saga (SAGA)

- **SAGA-1 Outbox** per §9.3 steps 1 and 2. AC: if the relay is stopped, events and outbox rows still commit together; starting the relay publishes them in id order.
- **SAGA-2 Idempotent consumer** (§9.3 step 3). AC: the same request delivered twice writes once and sends two responses with the same outcome.
- **SAGA-3 Ordering.** AC: 5 writes to one path in one reply end with the 5th version stored.
- **SAGA-4 Status updates** (§9.3 step 4). AC: success → CONFIRMED; a storage error → FAILED with an error; a late duplicate response doesn't change a final status.
- **SAGA-5 Sweeper.** AC: an event PENDING for over 2 minutes (fake clock) becomes FAILED with `TIMEOUT`.
- **SAGA-6 Crash safety.** AC (integration): stop the workspace consumer mid-reply, restart it; every file is stored exactly once and every event ends CONFIRMED.
- **SAGA-7 Remove the Phase 3 shortcut.** The internal PUT route and its HTTP FileSink are deleted. AC: the route returns 404.

### 13.10 Previews (PREV)

- **PREV-1 Start** per §11.3. AC: on a new project, `POST` → 202 STARTING, then RUNNING within 60 s locally; the URL serves the starter page.
- **PREV-2 Live sync.** AC *(manual + integration)*: saving `src/App.tsx` changes the preview within 5 s with no reload.
- **PREV-3 Proxy** per §11.6, including WebSockets for HMR. AC: unknown host → 404; a known host proxies; the HMR socket connects.
- **PREV-4 Reuse.** AC: a second `POST` while RUNNING returns 200 (not 202) with the same URL, and DB/runner inspection confirms no new container/pod was created.
- **PREV-5 Failure.** AC: a template with a broken `package.json` ends FAILED with `lastError` set, and the runner is removed.
- **PREV-6 Stop.** AC: `DELETE` (or soft-deleting the project) removes the runner and the route; the host then returns 404.

### 13.11 Web app (WEB)

- **WEB-1 Auth pages and session** (§12). AC *(manual)*: signup → dashboard; reload stays logged in; logout clears it; an expired token sends you to login and back after login.
- **WEB-2 Dashboard** with create, rename, delete, usage bar. AC *(manual)*: a VIEWER sees no rename or delete.
- **WEB-3 Members dialog.** AC *(manual)*: owner invites by email and changes roles; errors from §8.5 show inline.
- **WEB-4 Streaming chat.** Reads SSE with `fetch` and a stream reader (POST, so not `EventSource`). AC *(manual)*: the first event (`MESSAGE` or `file_start`) arrives within 3 s; input is disabled until `done`.
- **WEB-5 Event cards and status polling.** AC *(manual)*: badges move from pending to saved; a FAILED file shows its error.
- **WEB-6 Code tab.** AC *(manual)*: an edit saved with Ctrl/Cmd+S shows in the preview within 5 s; an AI change to the open file refreshes it.
- **WEB-7 Preview tab.** AC *(manual)*: all four states render as §12 says.

### 13.12 Kubernetes and CI (K8S, CI)

- **K8S-1 One command.** `make up` creates a kind cluster with ingress-nginx, builds and loads images (including `k8s/runner/Dockerfile`), and applies `k8s/` with kustomize. `make down` deletes it. AC *(manual)*: works on a fresh machine with Docker, kind, kubectl and make.
- **K8S-2 Workloads.** Namespaces `forge-core` and `forge-previews`. Postgres, Redis, Redpanda and MinIO as StatefulSets with PVCs, plus a MinIO init Job that creates bucket `projects` and the `runner` user with MinIO's built-in `readonly` policy (`RUNNER_S3_*`). Each service and `web`: Deployment (2 replicas for gateway, 1 for others), Service, readiness on `/health` and liveness on `/livez`, resource requests and limits, env from ConfigMap and Secret. AC *(manual)*: `kubectl get pods -n forge-core` all Ready.
- **K8S-3 Ingress.** `app.localtest.me` → web, with `/api` → gateway; `*.preview.localtest.me` → preview-proxy. AC *(manual)*: the core loop works at `http://app.localtest.me`.
- **K8S-4 Secrets.** Generated by kustomize `secretGenerator` from a git-ignored `k8s/.env`. AC: `k8s/.env` is git-ignored and no non-placeholder secret value exists in git (CI greps for real key prefixes like `sk-or-` and fails if `k8s/.env` is tracked).
- **K8S-5 Kubernetes runner** per §11.5. AC *(manual)*: with a warm pool, the starter preview is RUNNING in under 20 s.
- **K8S-6 Claim lock.** AC: 10 parallel starts against 10 idle pods claim 10 different pods (integration test against kind, or a unit test with a fake client and real Redis).
- **K8S-7 Reaper.** AC: a preview with `lastseen` older than 30 min (fake clock) is stopped.
- **K8S-8 Isolation.** NetworkPolicies: `forge-previews` pods may reach DNS, MinIO and the internet, and nothing else in the cluster; `automountServiceAccountToken: false`. AC *(manual)*: first prove NetworkPolicy enforcement with a deny-all test policy; if it is not enforced by kind's default CNI, recreate the cluster with `disableDefaultCNI: true` and install Calico. From a runner, `wget` to gateway, Postgres, Redis and the API server all fail; `npm install` still works.
- **K8S-9 RBAC.** Workspace's ServiceAccount has a Role in `forge-previews` only: pods get, list, watch, patch, delete; pods/exec create. AC *(manual)*: `kubectl auth can-i` checks in the README.
- **K8S-10 Zero file loss.** AC *(manual)*: deleting the workspace pod mid-reply still saves every file once (SAGA-6 on the cluster).
- **CI-1 Pull requests.** `ci.yml`: install with cache, then `turbo run lint typecheck test` for changed packages and their dependents. AC: a failing test fails the check; branch protection requires it.
- **CI-2 Images.** `release.yml` on push to `main`: build and push only changed services (and `web`, plus the `k8s/runner/Dockerfile` runner image when `services/workspace/template/` or `k8s/runner/` changes) to GHCR, tagged with the commit SHA and `latest`. AC: a web-only change builds only the web image.

### 13.13 Operations (OPS)

- **OPS-1 Tracing by request id** (§6.4) across HTTP and Kafka. AC: one request id finds the chat request, the outbox publish, the consumer save and the response in the logs.
- **OPS-2 Graceful shutdown.** On SIGTERM: stop accepting requests, finish in-flight requests (up to 20 s), finish the current Kafka message and commit, stop the relay after its current batch, close pools, exit 0. AC: SIGTERM during a reply loses no file.
- **OPS-3 End-to-end test.** `e2e/` runs against docker-compose with `LLM_MOCK_SCRIPT` configuring the AI SDK's mock model and a scripted reply: signup → create project → prompt → file CONFIRMED → preview serves the new text. AC: passes in CI.

### 13.14 Billing (BILL), optional

- **BILL-1 Checkout.** Creates a Razorpay test-mode subscription for PRO. AC: returns the ids the web checkout needs.
- **BILL-2 Webhook.** Verifies the signature; idempotent by event id (`billing_events`); on activation sets the subscription to PRO ACTIVE with `current_period_end`; deletes the `plan:{userId}` cache. AC: a bad signature → 400; a replayed event changes nothing; limits change on the next request.
- **BILL-3 Cancel.** Status CANCELED; PRO limits last until `current_period_end`, after which any read of the user's plan (`GET /auth/me`, `GET /internal/users/:id/plan`) resolves to FREE (cached `plan:{userId}` limits may lag by up to the 5-minute TTL). AC: with a fake clock past the period end, `/auth/me` shows FREE.

---

## 14. Non-functional requirements

| Id | Requirement |
|---|---|
| NFR-1 | First SSE event (`start`) within 1 s of the request reaching intelligence, before the model is called |
| NFR-2 | First event (`MESSAGE` or `file_start`) within 3 s at p50 with the default model (depends on the provider; measured, not enforced in tests) |
| NFR-3 | Local preview start under 60 s; warm-pool preview start under 20 s |
| NFR-4 | Preview update under 5 s after a file is CONFIRMED |
| NFR-5 | CRUD API p95 under 150 ms on a laptop, excluding cold start |
| NFR-6 | No AI-written file lost or duplicated across a restart of any one service (SAGA-6, K8S-10) |
| NFR-7 | Every service starts in under 5 s and passes readiness once its dependencies are up |
| NFR-8 | Test coverage: every requirement id with non-manual acceptance criteria appears in at least one automated test name; manual-only ids appear in the phase walkthrough |

---

## 15. Security

- **Untrusted code:** generated apps run only in runners. Runners have no service-account token, no route to core services, and read-only MinIO credentials (`projects` is the only bucket).
- **Internal routes:** bound to the cluster network; the gateway refuses `/internal/*`; Kubernetes NetworkPolicy in `forge-core` allows ingress to services only from the gateway, other core services and the ingress controller.
- **Auth:** JWT secret ≥ 32 bytes; tokens in `localStorage` are accepted for this project (XSS risk noted; a production build would use httpOnly cookies).
- **Paths:** §6.6 everywhere a path enters the system, including AI output.
- **Secrets:** never committed, never logged, never sent to the browser. The OpenRouter key lives only in intelligence.
- **Limits:** rate limit (GW-6), message length (AI-1), file size and count (§10.4), usage limit (USE-1).
- **Preview isolation from the app:** previews use a different host (`*.preview.…`) from the app, so a preview can't read the app's `localStorage`.

---

## 16. Testing strategy

- **Unit (Vitest):** parser, path normaliser, role checks, prompt builder, env loader.
- **Service integration (Vitest + Testcontainers):** each service against real Postgres, Redis, Redpanda and MinIO containers, using `fastify.inject` (or a real listening server for streaming tests like GW-5). Internal calls to other services are faked with small Fastify stubs. Services compute time cutoffs in TypeScript (`new Date()` / injectable clock) and pass them as query parameters rather than using SQL `now()` so fake-clock tests work.
- **LLM:** never called in tests. Use the AI SDK mock language model with scripted streams.
- **E2E:** OPS-3.
- **Manual checks** are allowed only where an AC says *(manual)*. Each phase's PR lists them with a one-line result.
- Test names start with the requirement id: `test("PRJ-4 refuses a 4th project on FREE", …)`.

---

## 17. Delivery phases

Each phase ends with its exit gate shown working. The next phase starts only after that.

| Phase | Goal | Requirements | Exit gate |
|---|---|---|---|
| 0 Setup | Monorepo, local infra, shared package | FND-1 … FND-6 | `pnpm build && pnpm test` green; every service's `/health` is 200 |
| 1 Accounts + gateway | Sign up and call the API safely | AUTH-1 … AUTH-7, GW-1 … GW-8 | Sign up, call `/api/auth/me` through the gateway; a forged `x-user-id` is ignored |
| 2 Workspace | Projects, members, files, template | PRJ-1 … PRJ-5, FILE-1 … FILE-5 | A new project's files, downloaded from MinIO, run with `npm run dev` |
| 3 Intelligence | Streaming AI chat that writes files | AI-1 … AI-7, HIST-1 … HIST-3, USE-1, USE-2 | A curl prompt streams a reply and edited files land in MinIO; the daily limit returns 429 |
| 4 Saga | Exactly-once file saving over Kafka | SAGA-1 … SAGA-7 | Kill workspace mid-reply; every file is saved once and every event ends CONFIRMED |
| 5 Local preview | Live preview with Docker | PREV-1 … PREV-6 | An AI edit hot-reloads the local preview within 5 s |
| 6 Web app | The full UI | WEB-1 … WEB-7 | The full loop works in the browser on docker-compose |
| 7 Kubernetes + CI | Same system on kind, warm pool, CI | K8S-1 … K8S-10, CI-1, CI-2 | The full loop works on kind; CI builds images on merge |
| 8 Hardening (+ billing) | Demo-ready | OPS-1 … OPS-3; BILL-1 … BILL-3 optional | Every item in §18 is done |

**Phase 3 shortcut:** until Phase 4, intelligence saves files with an HTTP `FileSink` that calls workspace `PUT /internal/projects/:id/file` directly, and sets the event CONFIRMED or FAILED from the response. The `FileSink` interface is defined so Phase 4 replaces it without changing the parser or routes.

---

## 18. Demo definition of done

- `make up` on a fresh kind cluster brings everything up.
- Sign up, create a project, prompt "Build a todo app with filters and dark mode".
- Status messages and file cards appear as the AI works; file cards go from pending to saved one by one.
- The preview is live; an edit in the code tab shows in the preview within 5 s.
- Deleting the workspace pod mid-reply still saves every file once.
- The README explains the architecture with the diagram, links this spec, and has a 2-minute demo recording.

---

## 19. Decisions and change log

| Date | Change | Reason |
|---|---|---|
| 2026-12-14 | v1.0 | First complete spec |
| 2026-12-14 | v1.1 (1.1) | Fix FILE-3 AC path example (`//etc/passwd`) to align with §6.6 single leading slash normalization |
| 2026-12-14 | v1.1 (1.2) | Remove `<tool>` tags, create `TOOL_LOG` on `read_files` execution, replace SSE `text` with `file_start`, update §10.2–§10.5, §12, AI-6 |
| 2026-12-14 | v1.1 (1.3) | Clarify `THOUGHT` SSE emission before `done` and skip on pre-first-token failure |
| 2026-12-14 | v1.1 (1.4) | Specify `chat_sessions` upsert, `chat_messages.content` streaming default, nullable `ChatEvent` fields, and `COMPLETE` history filter |
| 2026-12-14 | v1.1 (1.5) | Defer preview stop on soft-delete (`PRJ-5`) until Phase 5 and test under `PREV-6` |
| 2026-12-14 | v1.1 (1.6) | Resolve Q3 as Razorpay; clarify expired `CANCELED` plan resolution and 5-minute cache lag in `BILL-3` |
| 2026-12-14 | v1.1 (1.7) | Scope test-name traceability (`§0.5`, `NFR-8`, `AGENTS.md`) to non-manual requirements |
| 2026-12-14 | v1.1 (1.8) | Align `USE-1` 429 error with §6.2 shape (`USAGE_LIMIT_REACHED` message containing ISO reset timestamp) |
| 2026-12-14 | v1.1 (2.1) | Decouple `FND-1` Phase 0 AC from Phase 7 `CI-1` |
| 2026-12-14 | v1.1 (2.2) | Specify real listening server for `GW-5` streaming chunk test instead of `fastify.inject` |
| 2026-12-14 | v1.1 (2.3) | Add `LLM_MOCK_SCRIPT` env var (forbidden in `NODE_ENV=production`) for `OPS-3` e2e mock LLM |
| 2026-12-14 | v1.1 (2.4) | Make `PREV-4` AC testable via 200 status, URL match, and runner/DB inspection |
| 2026-12-14 | v1.1 (2.5) | Narrow `K8S-4` secret CI check so `.env.example` placeholders do not false-positive |
| 2026-12-14 | v1.1 (2.6) | Require app-computed timestamps in SQL queries for fake-clock test compatibility (`§16`) |
| 2026-12-14 | v1.1 (3.1) | Make `§9.3` step 3 crash-safe by writing `processed_events` and `project_files` in one post-MinIO transaction |
| 2026-12-14 | v1.1 (3.2) | Seed `lastseen:{host}` when preview becomes `RUNNING` and apply reaper to both Docker and K8s runners |
| 2026-12-14 | v1.1 (3.3) | Order `mc mirror` before `npm install`, preserve `node_modules`, clean up Docker sidecar/volume, filter ready K8s pods, and use `k8s/runner/Dockerfile` |
| 2026-12-14 | v1.1 (3.4) | Define default `STOPPED` preview, member/file 404s, directory `TreeNode.path`, and `STARTING` cancellation guard |
| 2026-12-14 | v1.1 (3.5) | Add missing runner/billing env vars to `§6.1` and `apps/web/Dockerfile` / `web` K8s workload |
| 2026-12-14 | v1.1 (4.1) | Keep default kind CNI by default; require deny-all NetworkPolicy proof in `K8S-8` with Calico fallback |
| 2026-12-14 | v1.1 (4.2) | Split `@forge/common` (browser-safe) and `@forge/common/server` exports in `§4.4` |
| 2026-12-14 | v1.1 (4.3) | Replace `@fastify/http-proxy` with `@fastify/reply-from` catch-all `/api/*`, `trustProxy`, rate-limit shape, and 300 s chat timeout |
| 2026-12-14 | v1.1 (4.4) | Cap `preview-proxy` HTTP GET retries, handle WS errors with 503, and scope `FND-4` to Fastify HTTP API services |
| 2026-12-14 | v1.1 (4.5) | Separate `/livez` liveness from `/health` readiness and scope gateway `/health` to Redis |
| 2026-12-14 | v1.1 (follow-up 1) | Align `WEB-4`, `NFR-2`, and `§18` with `MESSAGE`/`file_start` SSE events instead of raw streamed text |
| 2026-12-14 | v1.1 (follow-up 2) | Move runner sync marker to `/sync/ready` on a second shared volume outside `/app` in `§11.4` and `§11.5` |
| 2026-12-14 | v1.1 (follow-up 3) | Suppress `onFileStart` / `file_start` for invalid paths or files past the 20-file limit in `§10.4` and `§10.5` |
| 2026-12-14 | v1.1 (follow-up 4) | Provision MinIO `runner` user with built-in `readonly` policy (`RUNNER_S3_*`) in `FND-2` and `K8S-2`; align `§15` |
| 2026-12-14 | v1.1 (follow-up 5) | Build and push `k8s/runner/Dockerfile` in `CI-2` when `services/workspace/template/` or `k8s/runner/` changes |
| 2026-12-14 | v1.1 (Phase 0 stack 1) | Upgrade Node.js runtime and runner/preview images (`§5`, `§11.4`, `§11.5`) from Node 20 to Node 24 LTS (`node:24-alpine`) |
| 2026-12-14 | v1.1 (Phase 0 stack 2) | Specify `pg` (`node-postgres`) with Drizzle, `tsx` for dev, `tsc` for build, and `--env-file-if-exists` (no `dotenv`) in `§5` |
| 2026-12-15 | v1.1 (Phase 0 stack 3) | Use `cgr.dev/chainguard/minio` and `cgr.dev/chainguard/minio-client` pinned by digest (`§5`, `§11.4`, `§11.5`) because official MinIO images were removed from Docker Hub and Quay |
| 2026-12-15 | v1.1 (Phase 0 FND-2) | Update `FND-2` AC to verify bucket and `runner` readonly user via `mc ls` and `mc admin user info` |
| 2026-12-15 | v1.1 (Phase 1 auth 1) | Switch `bcrypt` to pure-JS `bcryptjs` (`§5`, `AUTH-6`) so Alpine images need no native build tools |
| 2026-12-15 | v1.1 (Phase 1 env) | Require `JWT_SECRET` ≥ 32 characters in `account` and `gateway` env schemas (`§6.1`) |
| 2026-12-15 | v1.1 (Phase 1 gw) | Scope `GW-6` 10/min bucket to `POST /api/auth/signup` and `POST /api/auth/login`, exempt `/health` and `/livez`, and use separate Redis keys |
| 2026-12-15 | v1.1 (Phase 1 internal) | Define `GET /internal/users?ids=` missing-id skip and 400 `VALIDATION_FAILED` on empty/malformed/>100 ids (`§8.3`) |
| 2026-12-15 | v1.1 (Phase 2 internal) | Define `PUT /internal/projects/:id/file` 200 response `{ path, sizeBytes, updatedAt }` (`§8.3`) |
| 2026-12-15 | v1.1 (Phase 2 api) | Define `POST`/`PATCH` member response `{ userId, name, email, role }` and plain code-unit sort order for `TreeNode` names (`§8.1`) |
| 2026-12-15 | v1.1 (Phase 2 file-2) | Touch `projects.updated_at` when deleting a file (`FILE-2`) |

Open questions (decide before the phase that needs them):

- Q1 (Phase 3): which default `MODEL` on OpenRouter, balancing cost and code quality.
- Q2 (Phase 7): whether the warm pool should scale with demand or stay at a fixed 3 pods.
