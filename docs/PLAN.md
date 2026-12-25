# Forge.ai: Build Plan

Ten vertical milestones, built strictly in order. Sources: `docs/SPEC.md` and `.claude/CLAUDE.md`. Tables and constraints: `docs/SCHEMA.md`.

## How each milestone works

1. Write the listed tests and watch them fail.
2. Implement until they pass.
3. Run the milestone's **Verify** command, then the common gate: `pnpm typecheck && pnpm lint && pnpm test`.
4. Record any non-obvious trade-off in `docs/DECISIONS.md`.

Each milestone is capped at 1–3 hours. M4, M5, M7 and M9 have the most scope. M8 is the least predictable, because it depends on a real cluster.

The Stop hook runs `pnpm typecheck` and `pnpm test` whenever `package.json` exists. `pnpm test` includes integration tests, so the Compose services must be running. Test setup fails fast with that message.

## Needed from you

| Before | What | Why |
|---|---|---|
| M1 | Make Docker available in this WSL distro | `docker` is not on the PATH here |
| M2 | Append the CHECK SQL from `SCHEMA.md` to the `init` migration | Migration files are closed to my edits by your settings |
| M4 (optional) | A Gemini API key in `.env` | Only for a manual smoke test; automated tests use a fake model |
| M8 | A k3s cluster with gVisor (`runsc`), plus `kubectl` | Needs root; not installed here |

## Version pins

Checked on npm on 2026-12-25.

| Package | Pin | Reason |
|---|---|---|
| `prisma`, `@prisma/client`, `@prisma/adapter-pg` | 7.10.1 (exact) | npm `latest` for `prisma` is 8.0.1 |
| `typescript` | 6.0.3 (exact) | typescript-eslint 8.77 requires `<6.1.0`; npm `latest` is 7.1.2 |
| `vite`, `@vitejs/plugin-react` | ^6.4, ^4.7 | Spec says Vite 6; plugin-react 6 needs Vite 8; Vitest 5 needs Vite 6.4 or newer |
| `react`, `react-dom` | ^18 | Spec |
| `fastify` | ^5.12 | CLAUDE.md |
| `ai`, `@ai-sdk/google`, `zod` | ^7.1, ^4.0, ^4 | Peer ranges are compatible |
| `vitest`, `bullmq` | ^5.1, ^6.9 | Current |

Prisma 7's `migrate dev` no longer runs `generate` or the seed, and the CLI no longer loads `.env`. The `db:*` scripts and `prisma.config.ts` handle these explicitly. Prisma is always invoked as `pnpm exec prisma`.

## Design decisions

These become the first entries in `docs/DECISIONS.md` during M1.

| # | Decision | Reason |
|---|---|---|
| D1 | One AI generation per project at a time. Manual edits and restores during it return 409. | Otherwise a turn could silently overwrite an edit made while it was running |
| D2 | Manual writes send `baseSnapshotId`; a stale base returns 409. The head moves by compare-and-swap under a project row lock. | Prevents lost updates and duplicate versions |
| D3 | If a turn aborts or fails, staged files are discarded, both messages are saved with their status, and tokens are settled. | A half-finished edit should not become the project head |
| D4 | Postgres is the only quota ledger. Reservation locks the user row, sums today's (UTC) usage, then inserts a `UsageLog` row. | One source of truth, and no Redis/Postgres drift |
| D5 | Each AI step extends the reservation if needed, or stops the loop. On abort, completed steps settle at actual usage and the interrupted step at an estimate. | AI SDK v7 documents no usage total for aborted streams |
| D6 | The runner has no database or S3 credentials. It uses an internal API listener on a separate, unpublished port with a service token. | Limits what a compromised runner can reach |
| D7 | The runner downloads files through presigned URLs and streams them into the sandbox as a tar. | The sandbox never sees a URL and needs no route to storage |
| D8 | Each Docker sandbox has its own internal network. npm traffic goes through an egress proxy that allows only the registry. | Blocks metadata, private ranges and other sandboxes by default |
| D9 | Previews use a separate registrable domain in production, and `*.preview.localhost` locally. | On a subdomain of the app they would be same-site, so `SameSite=Lax` would not protect the refresh cookie |
| D10 | **Refines SPEC 3.4.** The API signs a single-use 60-second ticket; the proxy exchanges it for the preview cookie. | The API cannot set a cookie on another domain |
| D11 | The web app reads SSE with `fetch`, not `EventSource`. | The access token is held in memory and sent as a header |
| D12 | Stripe webhooks refetch the subscription and upsert it under a row lock. | Duplicate and out-of-order events are harmless without an events table |

---

## M1: Monorepo scaffold, Docker Compose, shared package

**Files**
- Root: `package.json`, `pnpm-workspace.yaml`, `.npmrc`, `.nvmrc`, `.gitignore`, `.env.example`, `tsconfig.base.json`, `eslint.config.js`, `vitest.config.ts`
- `docker-compose.yml`: `postgres:17`, `redis:7`, RustFS (pinned tag), and a one-shot bucket-creation job, all with health checks
- `packages/shared/package.json`, `packages/shared/tsconfig.json`
- `packages/shared/src/index.ts`
- `packages/shared/src/schemas/{auth,project,file,snapshot,chat,deploy,billing}.ts`
- `packages/shared/src/events/{chat,deploy}.ts`: typed SSE unions
- `packages/shared/src/errors.ts`: domain error codes and their HTTP status
- `tests/infra/services.test.ts`, `docs/DECISIONS.md`

**Tests first**
- `schemas.test.ts`: email is lowercased; password 9/10/72/73 characters; name 0/1/50/51; message 0/1/8000/8001
- `path.test.ts`: rejects `..`, absolute paths, backslashes, control characters, `%2e%2e` and `%0e`; accepts `.env.example` and `src/[id]/page.tsx`
- `events.test.ts`: each event type round-trips; an unknown type is rejected
- `errors.test.ts`: every code has an HTTP status
- `services.test.ts`: Postgres reports 17, Redis answers, an S3 object round-trips

**Verify**
```bash
docker compose up -d --wait && pnpm typecheck && pnpm lint && pnpm test
```

## M2: Auth

**Files**
- `apps/api/{package.json,tsconfig.json,prisma.config.ts}`
- `apps/api/prisma/schema.prisma`, and `prisma/migrations/*_init/` (generated with `--create-only`, then you append the CHECK SQL)
- `apps/api/src/{app,server,config}.ts`, `src/lib/{prisma,redis}.ts`
- `apps/api/src/plugins/{auth,errors,rate-limit,path-guard,origin-check}.ts`
- `apps/api/src/modules/auth/{routes,service,tokens,password}.ts`
- `apps/api/src/modules/health/routes.ts`: `/health` and `/ready`
- `scripts/generate-keys.ts`: Ed25519 key pair for local use

**Tests first**
- `constraints.test.ts`: all 22 CHECK constraints exist, so a missed paste fails here; `prisma migrate diff` reports no drift
- `signup.test.ts`: normalised email, duplicate in different case returns 409, hash never returned, FREE subscription created
- `login.test.ts`: a wrong password and an unknown email give identical responses
- `tokens.test.ts`: rejects wrong `iss`, wrong `aud`, expired tokens, `alg: none` and HS256
- `refresh.test.ts`: rotation; reuse of an old token revokes the family; two concurrent refreshes yield one winner; cookie flags; foreign `Origin` rejected
- `logout.test.ts`: family revoked, cookie cleared
- `rate-limit.test.ts`: the 11th request in a minute returns 429
- `path-guard.test.ts`: raw and encoded traversal is rejected before auth runs

**Verify**
```bash
pnpm --filter api exec prisma migrate deploy && pnpm --filter api test auth constraints
```

## M3: Projects, RBAC, content-addressed snapshots

**Files**
- `apps/api/src/lib/s3.ts`: hash, conditional put, get, presign
- `apps/api/src/plugins/project-access.ts`: role check that every project route must declare
- `apps/api/src/modules/projects/{routes,service,members}.ts`
- `apps/api/src/modules/files/{routes,service}.ts`
- `apps/api/src/modules/snapshots/{routes,service,commit}.ts`: `commit.ts` is the only code that creates snapshots
- `apps/api/templates/starter/**`: React, Vite and Tailwind template, with a lockfile

**Tests first**
- `rbac.test.ts`: table of role × route, including non-members (404); fails if a project route declares no role
- `members.test.ts`: add, change and remove; the last owner cannot leave or be demoted, including two concurrent demotions
- `projects.test.ts`: a new project has snapshot v1 from the template; delete cascades
- `commit.test.ts`: 10 concurrent commits produce no duplicate or missing versions; stale base returns 409; an S3 failure leaves no snapshot row
- `blobs.test.ts`: identical content is stored once; content is verified against its hash on read
- `restore.test.ts`: creates a new head with the same blobs and leaves history intact; another project's snapshot ID returns 404

**Verify**
```bash
pnpm --filter api test projects members rbac snapshots files
```

## M4: AI generation

**Files**
- `apps/api/src/modules/ai/{routes,service,model,prompt}.ts`: `model.ts` allows a fake model to be injected
- `apps/api/src/modules/ai/tools.ts`: `read_files` (max 20), `write_file`, `delete_file`, `list_files`
- `apps/api/src/modules/ai/{changeset,context,lock}.ts`: staged writes, token-budgeted history, per-project generation lock
- `apps/api/src/modules/billing/{quota,sweep,plans}.ts`
- `apps/api/src/lib/sse.ts`: typed writer with heartbeat and disconnect detection

The loop is `streamText({ model, instructions, messages, tools, stopWhen: [isStepCount(10), quotaExhausted], abortSignal })`, read through `result.stream`.

**Tests first** (using `MockLanguageModelV4` from `ai/test`)
- `chat.test.ts`: event order; one turn with several writes creates exactly one snapshot; a turn with no writes creates none
- `context.test.ts`: the second turn's model call includes the first turn; old turns drop first when over budget
- `tools.test.ts`: reads see staged writes; 21 paths and traversal are rejected; tool errors return to the model
- `abort.test.ts`: disconnect during text and during a tool call; tokens settled, no snapshot, lock released
- `failure.test.ts`: a provider error emits `error`, saves FAILED messages and settles
- `quota.test.ts`: 20 parallel reservations cannot exceed the limit; 429 at the limit; settling twice charges once; the sweep settles expired rows; the day rolls over at UTC midnight
- `usage.test.ts`: confirms on a multi-step run which v7 usage field is the all-steps total, because the official docs disagree
- `lock.test.ts`: a second generation, a manual edit and a restore each return 409 during a turn
- `chat-rbac.test.ts`: VIEWER gets 403; the 11th chat request in a minute gets 429

**Verify**
```bash
pnpm --filter api test ai quota
```

## M5: Async deploy, Docker sandbox, reaper

**Files**
- `apps/api/src/modules/projects/deploy.ts`: enqueue, cap check, progress stream
- `apps/api/src/internal/{server,routes}.ts`: separate listener for file manifests, presigned URLs and status updates
- `apps/runner/{package.json,tsconfig.json}`, `apps/runner/src/{index,config,worker,sync,reaper,reconcile}.ts`
- `apps/runner/src/providers/{types,docker}.ts`: `SandboxProvider` interface and the Docker adapter
- `infra/sandbox/Dockerfile`: non-root Node image
- `infra/egress-proxy/*`: registry allowlist
- `docker-compose.yml`: add `api`, `runner`, `egress-proxy`, `docker-socket-proxy`
- `apps/runner/test/provider-contract.ts`: shared suite, reused in M8
- `e2e/deploy.e2e.ts`

**Tests first**
- `provider-contract.ts`: create, sync, install, start, ready, destroy; destroy is idempotent
- `docker-hardening.test.ts`: non-root, read-only root, all capabilities dropped, `no-new-privileges`, CPU, memory and PID limits, no socket mount, no credentials in the environment
- `docker-egress.test.ts`: metadata IP, private ranges, Postgres, Redis, RustFS and another sandbox are unreachable; the npm registry is reachable
- `deploy.test.ts`: 202 with `jobId`; VIEWER 403; a third active sandbox is refused, including under concurrency; redeploy replaces the old sandbox
- `internal.test.ts`: internal routes return 404 on the public port and 401 without the token; URLs are read-only, short-lived and limited to one project
- `reaper.test.ts`: idle expiry, activity extends it up to a hard maximum, route deleted, orphaned containers reconciled
- `sync.test.ts`: a manual edit reaches a live sandbox

**Verify**
```bash
docker compose up -d --build --wait && pnpm --filter runner test && pnpm test:e2e deploy
```
The end-to-end test deploys the starter template and gets a 200 from it.

## M6: Preview proxy and Stripe

**Files**
- `apps/preview-proxy/{package.json,tsconfig.json}`
- `apps/preview-proxy/src/{index,config,routes,ticket,cookie,proxy}.ts`
- `apps/api/src/modules/projects/preview-ticket.ts`
- `apps/api/src/modules/billing/{routes,stripe,webhook}.ts`
- `docker-compose.yml`: add `preview-proxy`

**Tests first**
- `ticket.test.ts`: VIEWER can get one, a non-member cannot; replayed, expired, tampered and wrong-slug tickets are rejected
- `cookie.test.ts`: `HttpOnly; Secure; SameSite=None; Partitioned`, no `Domain`; a cookie for one slug fails on another
- `proxy.test.ts`: HTTP and WebSocket pass through; the preview cookie is stripped before forwarding; the upstream cannot overwrite it; unknown or expired slug returns 404; the target always comes from Redis, never from the request
- `activity.test.ts`: traffic extends the idle TTL
- `stripe-webhook.test.ts`: bad signature 400; duplicate and out-of-order events converge on the same state
- `stripe-disabled.test.ts`: with `STRIPE_DISABLED=true`, billing pages work and nothing calls Stripe

**Verify**
```bash
pnpm --filter preview-proxy test && pnpm --filter api test stripe ticket && pnpm test:e2e preview
```

## M7: React frontend

**Files**
- `apps/web/{package.json,tsconfig.json,vite.config.ts,index.html,tailwind.config.ts}`
- `apps/web/src/app/{main,router,providers}.tsx`
- `apps/web/src/lib/{api,auth,sse,query-keys}.ts`
- `apps/web/src/features/auth/*`, `features/projects/*`, `features/members/*`, `features/billing/*`
- `apps/web/src/features/workspace/{Workspace,ChatPanel,FileTree,Editor,SnapshotHistory,PreviewPanel}.tsx`
- `apps/web/src/components/ui/*`, `apps/web/src/brand/{Logo.tsx,tokens.css}`
- `e2e/web.e2e.ts` (Playwright)

**Tests first**
- `sse.test.ts`: events split across chunks, multi-byte characters split across chunks, malformed frames, abort
- `api.test.ts`: parallel 401s trigger one refresh; tokens never reach `localStorage`
- `workspace.test.tsx`: switching `projectId` resets every panel
- `editor.test.tsx`: read-only for VIEWER and during a generation; a 409 keeps the user's text and offers a reload
- `chat.test.tsx`: files and messages update as events arrive; stop aborts the request
- `history.test.tsx`: restore updates the tree and editor
- `preview.test.tsx`: `sandbox` is always set; progress comes from SSE
- ESLint rule: no `setTimeout` or `setInterval` polling in `apps/web`

**Verify**
```bash
pnpm --filter web test && pnpm --filter web build && pnpm test:e2e web
```

## M8: Kubernetes sandbox

**Files**
- `apps/runner/src/providers/k8s.ts`, `apps/runner/src/providers/index.ts` (select by configuration)
- `infra/k8s/base/{namespace,runtimeclass,quota,limitrange,networkpolicy,rbac,kustomization}.yaml`
- `infra/k8s/base/{api,runner,preview-proxy,web}.yaml`
- `infra/k8s/overlays/{staging,prod}/kustomization.yaml`

Kustomize rather than Helm: there are only two environments and no outside consumers.

**Tests first**
- `k8s-podspec.test.ts`: `runtimeClassName: gvisor`, `activeDeadlineSeconds`, non-root, seccomp `RuntimeDefault`, no service account token, resource limits
- `manifests.test.ts`: PSA `restricted`; egress excludes all five CIDRs in the spec, allows DNS only to the cluster resolver, and covers IPv6; ingress only from the preview proxy; the runner's role is limited to the sandbox namespace
- `k8s.k8s.ts`: the M5 contract suite on the cluster; live probes confirm `169.254.169.254` and private ranges are blocked; a non-compliant pod is rejected; `dmesg` shows gVisor

**Verify**
```bash
kubectl apply -k infra/k8s/overlays/staging --dry-run=server && pnpm --filter runner test && pnpm test:k8s
```

## M9: Observability, images, CI

**Files**
- `apps/{api,runner,preview-proxy}/src/telemetry.ts`, `apps/api/src/plugins/metrics.ts`
- `apps/{api,runner,preview-proxy,web}/Dockerfile`, `apps/web/nginx.conf`, `.dockerignore`
- `infra/otel/collector.yaml`, `infra/prometheus/{prometheus,alerts}.yml`
- `infra/grafana/{provisioning/**,dashboards/forge.json}`
- `docker-compose.yml`: `obs` profile
- `k6/load.js`: uses the fake model
- `.github/workflows/ci.yml`: lint, typecheck, unit, e2e, then Docker build and Trivy

**Tests first**
- `metrics.test.ts`: TTFT, active sandboxes, deploy duration, HTTP latency and token usage are exposed on the internal listener only; no user IDs or slugs as labels
- `ready.test.ts`: `/ready` returns 503 when Postgres, Redis or S3 is down; `/health` stays 200
- `shutdown.test.ts`: SIGTERM stops new work, settles open streams and exits within the deadline
- `trace.test.ts`: one trace spans request, job and runner
- `images.test.ts`: every image runs as non-root

**Verify**
```bash
docker compose --profile obs up -d --build --wait && k6 run k6/load.js
for a in api runner preview-proxy web; do trivy image --exit-code 1 --ignore-unfixed --severity HIGH,CRITICAL forge-$a; done
```
CI itself can only be proven once the repository is pushed to GitHub.

## M10: Final E2E, threat model, README

**Files**
- `e2e/{journey,tenant-isolation,resilience}.e2e.ts`
- `docs/THREAT_MODEL.md`, `README.md`, `docs/DECISIONS.md`

**Tests first**
- `journey.e2e.ts`: sign up, create, chat, edit, restore, deploy, open the preview, reap
- `tenant-isolation.e2e.ts`: a second user tries every project, file, snapshot, job stream and preview belonging to the first
- `resilience.e2e.ts`: API killed mid-generation (sweep settles, lock expires); runner killed mid-deploy (session ends, no orphan)

**Documents**
- `THREAT_MODEL.md`: STRIDE per trust boundary. Every mitigation names the test that proves it, and residual risks are listed.
- `README.md`: quick start, architecture, and recorded k6 results with the hardware used

**Verify** (from a clean checkout)
```bash
docker compose up -d --build --wait && pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e
```

---

## Spec coverage

| SPEC section | Milestones |
|---|---|
| 2 Architecture | M1, M5, M6, M7, M8 |
| 3.1 Auth and roles | M2 (auth), M3 (roles), M4 (chat rate limit) |
| 3.2 Snapshots and editing | M3, M5 (push edits to the sandbox), M7 (editor) |
| 3.3 AI generation | M4 |
| 3.4 Deploys, reaping, private previews | M5, M6, M8 |
| 3.5 Observability, testing, DevOps | M2 (health routes), M9, M10 |
| 4 Stripe with `STRIPE_DISABLED` | M6 |

## Known limits in v1.0

- **No email verification or password reset.** The spec does not include them, so an account does not prove ownership of its email address.
- **Members must already have an account.** There is no invitation table, so an owner can learn whether an email is registered. Rate limiting reduces this.
- **Unreferenced S3 blobs are not deleted.** Safe garbage collection needs its own design; the `sha256` index is there for it.
- **Docker sandboxes share the host kernel.** They are for local use and CI only; production uses gVisor.
