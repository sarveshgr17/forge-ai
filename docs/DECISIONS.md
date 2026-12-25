# Decisions

Non-obvious trade-offs, oldest first. D1–D12 were made while planning (`docs/PLAN.md`); D13 onward during the build.

## D1: One AI generation per project at a time

Manual edits and restores during it return 409.

**Why:** Otherwise a turn could silently overwrite an edit made while it was running.

## D2: Manual writes send `baseSnapshotId`; a stale base returns 409

The head moves by compare-and-swap under a project row lock.

**Why:** Prevents lost updates and duplicate versions.

## D3: If a turn aborts or fails, staged files are discarded, both messages are saved with their status, and tokens are settled

**Why:** A half-finished edit should not become the project head.

## D4: Postgres is the only quota ledger

Reservation locks the user row, sums today's (UTC) usage, then inserts a `UsageLog` row.

**Why:** One source of truth, and no Redis/Postgres drift.

## D5: Each AI step extends the reservation if needed, or stops the loop

On abort, completed steps settle at actual usage and the interrupted step at an estimate.

**Why:** AI SDK v7 documents no usage total for aborted streams.

## D6: The runner has no database or S3 credentials

It uses an internal API listener on a separate, unpublished port with a service token.

**Why:** Limits what a compromised runner can reach.

## D7: The runner downloads files through presigned URLs and streams them into the sandbox as a tar

**Why:** The sandbox never sees a URL and needs no route to storage.

## D8: Each Docker sandbox has its own internal network

npm traffic goes through an egress proxy that allows only the registry.

**Why:** Blocks metadata, private ranges and other sandboxes by default.

## D9: Previews use a separate registrable domain in production, and `*.preview.localhost` locally

**Why:** On a subdomain of the app they would be same-site, so `SameSite=Lax` would not protect the refresh cookie.

## D10: The API signs a single-use 60-second ticket; the proxy exchanges it for the preview cookie

Refines SPEC 3.4.

**Why:** The API cannot set a cookie on another domain.

## D11: The web app reads SSE with `fetch`, not `EventSource`

**Why:** The access token is held in memory and sent as a header.

## D12: Stripe webhooks refetch the subscription and upsert it under a row lock

**Why:** Duplicate and out-of-order events are harmless without an events table.

## D13: `@forge/shared` exports its TypeScript source; there is no build step

**Why:** Node 24 strips types natively and Vite and Vitest read TypeScript, so a stale `dist` cannot exist. Costs: relative imports need `.ts` extensions, and syntax that emits code (`enum`, parameter properties) is off.

## D14: File paths containing any percent-encoded byte (`%` and two hex digits) are rejected, not decoded and checked

**Why:** Covers `%2e%2e`, `%0e` and double encoding with one rule. The cost is that a file literally named `a%20b` cannot be stored.

## D15: Password length is counted in characters, so M2 should hash with Argon2id rather than bcrypt

**Why:** bcrypt ignores everything past 72 bytes, and 72 characters can be more than that. Both are allowed by SPEC 3.1.

## D16: The infra tests run as part of `pnpm test` and fail if the Compose services are down

**Why:** A skipped test would look like a pass. `pnpm --filter @forge/shared test` runs without Docker.

## D17: The Compose bucket job stays running after it creates the bucket

PLAN M1 calls for a one-shot job. It does its work once, then idles behind a health check.

**Why:** `docker compose up --wait` returns 1 when any container exits, even with code 0.

## D18: Postgres is published on host port 55432, not 5432

**Why:** 5432 is often taken by a local Postgres, including on the Windows side of WSL, where `ss` does not show it. `POSTGRES_PORT` and `DATABASE_URL` override it.
