# Forge.ai — Technical Specification (v1.0)

## 1. Product Goal
Forge.ai is a multi-tenant AI full-stack web application builder where users describe an app in natural language, watch files stream into an editable Monaco workspace, iterate with full conversational memory, roll back to any prior snapshot, and launch isolated live previews.

## 2. Core Architecture
- **Control Plane (`apps/api`):** Single Fastify 5 modular monolith (Node 24, TypeScript, Prisma 7, PostgreSQL 17, Redis 7, BullMQ).
  - Modules: `auth`, `projects`, `files`, `snapshots`, `ai`, `billing`, `app-data`.
  - Object Storage: S3-compatible via `@aws-sdk/client-s3` (RustFS locally, Cloudflare R2 / S3 in prod).
- **Execution Plane (`apps/runner` + `apps/preview-proxy`):**
  - `SandboxProvider` interface with 2 adapters:
    1. `DockerSandboxProvider` (local dev & CI — hardened non-root containers via Docker API so `Run preview` works out of the box with `docker compose up`).
    2. `K8sSandboxProvider` (staging/prod `k3s` cluster — Pods with gVisor `runtimeClassName: gvisor`, Pod Security Admission `restricted`, `ResourceQuota`, `activeDeadlineSeconds`, and egress `NetworkPolicy` blocking `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`, and `100.64.0.0/10`).
  - `apps/preview-proxy`: Resolves unguessable preview slugs via Redis, validates short-lived signed preview cookies, and reverse-proxies HTTP + WebSockets to the sandbox.
- **Web App (`apps/web`):** React 18, Vite 6, TypeScript, Tailwind CSS, Radix UI, TanStack Query, editable Monaco Editor. Original Forge.ai branding (clean modern geometric mark, cool blue palette).

## 3. Core Functional Flows

### 3.1 Authentication & Authorization
- `POST /api/auth/signup`: Unique lowercased `email`, `name` (1–50), `password` (10–72, Argon2id or bcrypt cost 12).
- `POST /api/auth/login`, `POST /api/auth/refresh`, `POST /api/auth/logout`.
- `POST /api/auth/verify-email`, `/verify-email/resend`, `/forgot-password`, `/reset-password`: single-use links by email. Chat, preview deploys and publishing need a confirmed address (D104, D113).
- `PATCH|DELETE /api/auth/account`, `POST /api/auth/account/{email,password,sign-out-others}`, `GET|PATCH /api/auth/account/preferences`.
- Short-lived EdDSA (Ed25519) access JWT (15m, `iss`/`aud` validated) + rotating SHA-256 hashed refresh token stored in Postgres and sent as `HttpOnly; Secure; SameSite=Lax` cookie.
- Redis-backed `@fastify/rate-limit` on auth (10 req/min/IP; refresh 120, D22) and AI chat (10 req/min/user).
- Project roles: `OWNER`, `EDITOR`, `VIEWER`.
  - `VIEWER`: read project, files, chat history, view active preview. Cannot chat, edit files, or trigger deploys.
  - `EDITOR`: `VIEWER` + AI chat, manual file editing, snapshot restore, trigger deploys.
  - `OWNER`: `EDITOR` + publish, see the app's data, rename, delete, invite/remove/change member roles (last-owner protected).

### 3.2 Atomic Versioned Snapshots & Editable Code
- Every project starts from a seeded React + Vite + Tailwind starter template stored as Snapshot `v1`.
- Files are content-addressed in S3 (`blobs/<sha256>`); Postgres tracks `ProjectSnapshot` and `SnapshotFile(snapshotId, path, sha256, sizeBytes)`.
- `PUT /api/projects/:id/files`: Manual edit from Monaco (EDIT required) creates a new snapshot and pushes the updated file to any active sandbox. Committed AI turns and restores are pushed too (D95).
- `POST /api/projects/:id/snapshots/:snapshotId/restore`: Atomically creates a new head snapshot pointing to the target snapshot's blobs.

### 3.3 AI Generation Loop (Vercel AI SDK v7 + Gemini)
- `POST /api/projects/:id/chat/stream`: Requires EDIT permission. Validates message length (1–8,000 chars).
- **Token Accounting:** Atomically reserves estimated daily token budget before calling Gemini; settles actual prompt + completion + thinking tokens on stream finish *or* client abort. Returns `429` when daily limit is reached.
- **Multi-Turn Context:** Loads the last N turns (token-budgeted) + current file tree and sends them to Gemini via `streamText({ model, instructions, messages, tools, stopWhen: isStepCount(10) })`.
- **Think (D94):** With `think: true` a turn thinks harder, may take 20 steps, and has the app built in a sandbox before it commits, with up to two tries to fix it (`event: check`). FREE: 3 a day. Only the daily token limit caps their tokens (D111). Every turn reports its cost (`event: usage`).
- **Silent Model (D98):** A step that sends nothing for 60 seconds starts over, up to twice, without losing the finished steps (`event: retry`).
- **Native Tools:** `read_files` (max 20 paths), `write_file`, `edit_file` (D102), `delete_file`, `list_files`, `enable_backend` (D108).
- **Atomic Persistence:** Tool writes stage into an in-memory turn changeset and stream typed SSE frames (`event: tool`, `event: file`, `event: message`, `event: reasoning`, `event: error`) immediately. On turn completion, all staged changes + user/assistant messages commit in **one Postgres transaction** as a new `ProjectSnapshot` and emit `event: snapshot`.

### 3.4 Async Preview Deploys & Automatic Reaping
- `POST /api/projects/:id/deploy` (EDITOR or OWNER with a confirmed address): Enqueues a BullMQ `deploy` job and returns `{ jobId }` (`202 Accepted`).
- `GET /api/projects/:id/deploy/:jobId/stream`: Streams build step progress (`queued`, `provisioning`, `syncing`, `installing`, `ready`, `failed`) over SSE.
- `DELETE /api/projects/:id/deploy` (EDIT required): Stops the preview (D96). A deploy that fails because of the app sends what it printed (D97).
- **Zero Master Credentials in Sandboxes:** The runner downloads project files using short-lived, read-only per-file presigned S3 URLs generated by `apps/api`.
- **Auto-Reaping:** Every deploy schedules a delayed BullMQ `reap-sandbox` job (default 30 min idle TTL) and enforces a per-user active sandbox cap (default 2) + namespace `ResourceQuota`. Expired sandboxes are terminated and their Redis routes deleted.
- **Private Previews:** Preview URLs use random 24-char slugs (`https://<slug>.preview.<domain>`). After checking the VIEWER role or higher, `apps/api` issues a single-use ticket valid for 60 seconds. `apps/preview-proxy` exchanges it for a signed `HttpOnly` preview cookie. Rendered in `<iframe sandbox="allow-scripts allow-forms allow-same-origin">`.

### 3.5 Published Apps and Their Data
- `POST /api/projects/:id/publish` (OWNER, confirmed address): builds the head and puts it at `https://<name>.<SITES_URL>`, for anybody (D107). `GET` tells the state, `GET .../stream` follows it over SSE, `DELETE` takes the app offline.
- Apps with a `forge.data.json` have a database and accounts at `/__forge/api` on their own origin, separate for preview and published app (D108).
- `GET /api/projects/:id/data` and the routes below it (OWNER): the Data tab.

### 3.6 Observability, Testing & DevOps
- Separate `/health` (liveness) and `/ready` (Postgres, Redis, S3 checks) endpoints; graceful `SIGTERM` shutdown.
- OpenTelemetry traces + Prometheus `/metrics` (TTFT, active sandboxes, deploy duration, HTTP p95/p99, token usage) + Grafana dashboard in `docker-compose.yml`.
- Multi-stage non-root Dockerfiles for `api`, `runner`, `preview-proxy`, and `web` (Nginx).
- GitHub Actions CI: `lint` -> `typecheck` -> `unit tests` -> `e2e tests` -> Docker build + Trivy vulnerability scan.
- Security artifacts in `docs/`: `THREAT_MODEL.md` (STRIDE for untrusted runner), `DECISIONS.md` (ADRs), and `k6/` load-test script with recorded results in `README.md`.

## 4. Explicit Non-Goals (Out of Scope for v1.0)
- No Kafka, no Eureka/Config Server, no separate CRUD microservices.
- No `pgvector` or RAG search.
- No custom user domains, GitHub OAuth sync, collaborative CRDT multi-cursor editing, or image/file attachments in chat.
- No real money Stripe checkout required to demo (Stripe billing portal + webhook idempotency implemented cleanly with `STRIPE_DISABLED=true` supported for local/CI).
