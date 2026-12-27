# Forge.ai — Engineering Rules

## Architecture Boundaries (Non-Negotiable)
- Monorepo using `pnpm` workspaces + Node 24 LTS + strict TypeScript (ESM).
- **2 runtime boundaries ONLY:**
  1. `apps/api`: Modular monolith (Fastify 5 [>=5.12] + Prisma 7 [pin `prisma@7` and `@prisma/client@7`, always invoke via `pnpm exec prisma`, never unpinned `npx prisma`] + Postgres 17 + Redis 7 + BullMQ). Modules: `auth`, `projects`, `files`, `snapshots`, `ai`, `billing`. No separate CRUD microservices, no Kafka.
  2. `apps/runner` + `apps/preview-proxy`: Isolated execution & preview routing plane for untrusted user/AI code.
- `packages/shared`: Shared Zod schemas, typed SSE event unions, and domain error codes imported by both backend and `apps/web`.

## Commands
- `pnpm typecheck` — TypeScript check across all workspaces
- `pnpm lint` — ESLint across all workspaces
- `pnpm test` — Vitest unit & integration suites
- `pnpm test:e2e` — Full-stack E2E suite against Docker infra

## Hard Security & Correctness Rules
1. **Auth:** EdDSA (Ed25519) 15-min access JWTs + rotating hashed refresh tokens in `HttpOnly; SameSite=Lax` cookies. Never store tokens in `localStorage`. Emails must be lowercased and `UNIQUE NOT NULL`. Passwords >= 10 chars.
2. **Zero Internal Exposure:** Never expose internal endpoints on public routes. Reject path traversal (`..`, `%0e`) before routing/auth.
3. **AI & File Writes:** Use Vercel AI SDK v7 (`ai` + `@ai-sdk/google`) with `instructions`, `tool({ inputSchema, execute })`, and `stopWhen: isStepCount(N)`. Never parse `<file>` XML tags with regex. Always include prior conversation turns and commit all file writes per turn as one atomic `ProjectSnapshot`.
4. **Quotas:** Reserve daily token budget in Redis/Postgres *before* streaming and settle on completion or abort. Never skip accounting on client disconnect.
5. **Runner Isolation:** Never mount master S3 credentials in preview pods/containers. Fetch project files via short-lived per-project presigned URLs only. Block private CIDRs and cloud metadata (`169.254.0.0/16`, `100.64.0.0/10`). Every preview must have a TTL reaper.
6. **Frontend:** Use TanStack Query for server state and typed SSE events (`message`, `reasoning`, `tool`, `file`, `snapshot`, `error`). Never use hardcoded `setTimeout` polling loops. Always set `sandbox` on preview `<iframe>` and key workspace panels by `projectId`.
7. **Workflow:** Write failing tests first (TDD) for auth, RBAC, snapshots, quotas, and runner lifecycle. Update `docs/DECISIONS.md` whenever a non-obvious trade-off is made.
