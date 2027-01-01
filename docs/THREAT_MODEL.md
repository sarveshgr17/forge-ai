# Threat model

STRIDE for Forge.ai v1.0. Forge.ai runs code that strangers and a language model wrote, next to other people's projects. That is the main threat, and most of this document is about it.

Each mitigation names the code, the decision (`D…` in [DECISIONS.md](DECISIONS.md)) and the test that proves it. What is not solved is in [Residual risks](#residual-risks). Nobody outside the project has reviewed or attacked it.

## Scope

| Plane | Parts | Trust |
|---|---|---|
| Control | `apps/web` (Nginx), `apps/api`, Postgres, Redis, object storage | Trusted. Holds every secret |
| Execution | `apps/runner` | Trusted code, with as few rights as possible |
| Execution | `apps/preview-proxy` | Trusted code that faces both the internet and sandboxes |
| Execution | Published apps | **Hostile** pages, which only run in the browsers of visitors |
| Execution | Sandboxes | **Hostile.** Assume that an attacker controls every process in them |

**What we protect:** projects and conversations, accounts and sessions, signing keys and service tokens, the token budget (money), and the machines.

**Who attacks:** an anonymous visitor; a signed-in user who goes for another tenant; a member who wants more rights; the author of a project, or of an npm package in it, whose code runs in a sandbox; another website that the user has open.

**Out of scope:** a compromised host, cluster administrator, CI or cloud account, the internals of Stripe and Google, and volumetric DDoS.

## Trust boundaries

```mermaid
flowchart LR
  browser([Browser])
  subgraph control [Control plane]
    nginx[Nginx] --> api[API :3000]
    internal[API, internal :3001]
    data[(Postgres, S3)]
    redis[(Redis)]
    api --- data
    api --- redis
  end
  subgraph execution [Execution plane]
    runner[Runner]
    proxy[Preview proxy :3002]
    subgraph hostile [Hostile]
      sandbox[Sandbox]
    end
  end
  browser -- "B1: JWT, refresh cookie" --> nginx
  browser -- "B2: ticket, then cookie" --> proxy
  visitor([Visitor of a published app]) -- "B7: nothing, or the app's own session" --> proxy
  runner -- "B3: runner token" --> internal
  proxy -- "B3: proxy token, its own routes" --> internal
  runner --- redis
  proxy --- redis
  runner -- "B4: Docker or Kubernetes API" --> sandbox
  proxy -- "B5: HTTP, WebSocket" --> sandbox
  sandbox -- "B6: npm registry" --> internet([Internet])
```

## Control plane

### Spoofing

| Threat | Mitigation | Proof |
|---|---|---|
| Forged access token: another key, `alg: none`, or HS256 with the public key | Only EdDSA is accepted, with issuer, audience and expiry (`apps/api/src/modules/auth/tokens.ts`) | `e2e/security.e2e.ts`, `apps/api/test/auth/tokens.test.ts` |
| Stolen refresh token | It rotates with each use and is stored as a SHA-256 hash. Using an old one ends the whole family (D19, D20) | `e2e/security.e2e.ts`, `auth/refresh.test.ts` |
| A script steals the session | The refresh token is `HttpOnly`, and the access token is only in memory (D62) | `e2e/web.e2e.ts` |
| Another site uses the cookies (CSRF) | `SameSite=Lax`, and writes from a foreign `Origin` are refused (D24, `plugins/origin-check.ts`) | `e2e/security.e2e.ts` |
| Guessing passwords, or which accounts exist | Argon2id, 10 tries a minute per address, and the same answer and work for an unknown email (`auth/password.ts`) | `auth/login.test.ts`, `auth/rate-limit.test.ts` |
| Forged address in `X-Forwarded-For` | It is believed only from private addresses, and Nginx appends what it sees (D82) | `auth/rate-limit.test.ts`, `tests/infra/web-image.test.ts` |
| Taking an account with a link from an email | 32 random bytes, stored as a hash, for one purpose, once, for an hour (a day to confirm an address). A new password ends all sessions (D104) | `auth/account.test.ts`, `e2e/publish.e2e.ts` |
| Taking an account from a browser that is left open | A new address, a new password and deletion ask for the password (D104) | `auth/account.test.ts` |
| Forged Stripe webhook | The signature is checked on the raw bytes. An event only says which customer to look up (D12, D58) | `billing/stripe-webhook.test.ts` |

### Tampering

| Threat | Mitigation | Proof |
|---|---|---|
| Path traversal in URLs | Refused by raw URL before routing and auth, in Nginx (D86) and in the API (D23, `plugins/path-guard.ts`) | `e2e/security.e2e.ts` |
| Path traversal in file names | One schema for users and the AI: relative, no `..`, no escapes (D14, `packages/shared/src/schemas/file.ts`), and a `CHECK` in Postgres | `e2e/security.e2e.ts`, `path.test.ts` |
| Lost or mixed updates | Compare-and-swap on the head under a row lock; one AI turn at a time; one snapshot per turn (D1, D2, D32) | `snapshots/commit.test.ts`, `ai/lock.test.ts` |
| Changed blobs | They are named by their SHA-256, written once, and checked when the API reads them (D28) | `snapshots/blobs.test.ts` |
| Instructions hidden in files or messages steer the model | Its tools only see the files of this project, with the same path rules, and every turn can be rolled back (`ai/tools.ts`) | `ai/tools.test.ts` |

### Repudiation

| Threat | Mitigation | Proof |
|---|---|---|
| "I did not change that" | Snapshots are never changed, and have an author and a source. Messages have an author | `snapshots/restore.test.ts` |
| "I did not use those tokens" | One ledger row per turn, reserved before and settled once, also after an abort or a crash (D4, D35) | `billing/quota.test.ts`, `e2e/resilience.e2e.ts` |

There is no audit log of sign-ins, role changes or deletions: see [R9](#residual-risks).

### Information disclosure

| Threat | Mitigation | Proof |
|---|---|---|
| Reading another tenant's project by its ID (IDOR) | Each project route checks membership, and the API does not start if one declares no role (D26). Outsiders get the same 404 as for a project that does not exist | `e2e/tenant-isolation.e2e.ts` for each route, `projects/rbac.test.ts` |
| Reading another tenant's snapshot through a project of one's own | Lookups are within the project, and composite foreign keys keep it so in the database (D29) | `e2e/tenant-isolation.e2e.ts` |
| Reaching the internal API or the metrics | They have a port of their own that is not published. Three tokens, which must differ, each open only their own routes (D6, D54, D77) | `e2e/security.e2e.ts`, `deploy/internal.test.ts` |
| Project files run as a page on our origin | They are only sent as text in JSON, and stored as `application/octet-stream` (D30) | `files/files.test.ts` |
| Errors, logs, metrics or traces say too much | Users see domain errors only. Metrics have no IDs, and traces have no messages of errors (D78, D79) | `telemetry/metrics.test.ts`, `packages/telemetry/test` |

### Denial of service

| Threat | Mitigation | Proof |
|---|---|---|
| Running up the AI bill | A budget per user and day, reserved in Postgres before the call and extended for each step (D4, D5, D34); 10 messages a minute | `billing/quota.test.ts` |
| Hanging up to avoid the charge | An aborted turn is settled (D36), and the sweep settles after a crash (D35) | `ai/abort.test.ts`, `e2e/resilience.e2e.ts` |
| A crash leaves a project locked | The lock expires after 30 seconds (D32) | `e2e/resilience.e2e.ts` |

### Elevation of privilege

| Threat | Mitigation | Proof |
|---|---|---|
| A `VIEWER` writes, or an `EDITOR` manages | The role is read from Postgres for each request, and so is in force at once, whatever the token says | `e2e/security.e2e.ts`, `projects/rbac.test.ts` |
| Racing a demotion | Member changes and AI commits check the role again under the lock (D27, D37) | `projects/members.test.ts` |
| A container breakout from a service | Every image runs as uid 1000, with a read-only root and no capabilities, and has no package manager | `tests/infra/images.test.ts`, `manifests.test.ts` |

## Execution plane

### Spoofing

| Threat | Mitigation | Proof |
|---|---|---|
| Opening someone else's preview | The slug is random (24 characters) and not enough. A ticket needs `VIEWER`, works once within 60 seconds and for one slug; the cookie is for one slug (D10, D52) | `e2e/tenant-isolation.e2e.ts`, `preview-proxy/test/ticket.test.ts` |
| Passing a ticket off as a cookie, or the reverse | They have different audiences (D52) | `e2e/tenant-isolation.e2e.ts` |
| Somebody in one app poses as a user of another app, or of its preview | A session is looked up together with the project and environment, which come from the address (D108) | `apps/api/test/app-data.test.ts`, `e2e/publish.e2e.ts` |
| Another site uses the session of an app's user | A foreign `Origin` gets 403, and the cookie is `HttpOnly` (D108) | `preview-proxy/test/apps.test.ts` |
| Guessing the passwords of an app's users | Argon2id, 10 tries a minute per address and 60 per app, and the same answer for an unknown one | `apps/api/test/app-data.test.ts` |
| A sandbox poses as the runner | It has no token, and no route to the internal API (D6, D8) | `e2e/security.e2e.ts` |

### Tampering

| Threat | Mitigation | Proof |
|---|---|---|
| One preview writes to another with the user's cookie | A foreign `Origin` gets 403, WebSockets included (D55) | `e2e/tenant-isolation.e2e.ts`, `preview-proxy/test/proxy.test.ts` |
| An app plants a preview cookie | The proxy drops cookies with our names, and `Domain` from the rest. On https the name has the `__Host-` prefix (D55) | `e2e/tenant-isolation.e2e.ts`, `cookie.test.ts` |
| Pointing the proxy at another target (SSRF) | The target comes from Redis by slug, never from the request | `preview-proxy/test/proxy.test.ts` |
| Request smuggling | Headers of the connection are dropped, bodies framed again, and only WebSocket upgrades pass (D57) | `preview-proxy/test/proxy.test.ts` |

### Repudiation

Each sandbox has a session row with who deployed it, which snapshot, and how it ended. What code does inside is not recorded, and its output is thrown away, except for the end of a failed build (D94), which is saved with the chat for the model, and of a failed deploy (D97), which is kept for an hour and shown to the project's members. The egress proxy logs each connection in Docker; on Kubernetes nothing does (R3).

### Information disclosure

| Threat | Mitigation | Proof |
|---|---|---|
| Code in a sandbox reads our secrets | There are none. The runner downloads files by presigned URLs that read one blob for 2 minutes, and passes only the contents on (D7) | `e2e/security.e2e.ts` searches every process for the real values |
| Cloud metadata, private networks, our services | Docker: an internal network for each sandbox, without a gateway, so there is no route (D8, D46). Kubernetes: a default-deny `NetworkPolicy` that also blocks reserved ranges and IPv6 (D71). The runner fails a deploy if the policy is not enforced (D72) | `e2e/security.e2e.ts`, `docker-egress.test.ts`, `k8s-egress.k8s.ts` |
| Getting there through the egress proxy | It opens tunnels to `registry.npmjs.org:443` only, and refuses private addresses even for that name (`infra/egress-proxy/squid.conf`) | `e2e/security.e2e.ts` |
| Reading another sandbox | Each has a network of its own. The preview proxy is on all of them, and asks for a cookie there too (D56) | `docker-egress.test.ts`, `e2e/tenant-isolation.e2e.ts` |
| Reading data of an app without the right to | Five kinds of access, checked by the API for each request, and never by the app's code (D108). Only owners see the Data tab | `apps/api/test/app-data.test.ts`, `projects/rbac.test.ts` |
| A build smuggles files out through what it publishes | Only ordinary files with valid paths are taken from the archive, no links (D107) | `runner/test/publish.test.ts` |
| An app reads the preview cookie, or who is looking | The proxy strips both before it passes a request on | `e2e/tenant-isolation.e2e.ts` |
| Metrics, which share a network with sandboxes | A token of their own (D77) | `e2e/security.e2e.ts` |

### Denial of service

| Threat | Mitigation | Proof |
|---|---|---|
| Using up CPU, memory, disk or processes | 1 CPU, 1.5 GB, files in size-limited memory (D47, D73), and 256 processes in Docker. For Kubernetes see R4 | `docker-hardening.test.ts`, `k8s-hardening.k8s.ts` |
| Unverified accounts consume preview capacity | The API checks email verification before starting or restarting a preview. Project roles still govern viewing and stopping (D113) | `auth/account.test.ts`, `e2e/deploy.e2e.ts` |
| Many sandboxes | 2 per user under a row lock (D40), and a `ResourceQuota` for all. Build checks have none of those 2, but each user has one at a time, and a runner does two (D94) | `deploy/deploy.test.ts`, `billing/quota.test.ts`, `k8s-cluster.k8s.ts` |
| Build checks that never end | The API waits 2 minutes, and the reconciler removes a sandbox whose check nobody waits for (D94) | `deploy/checks.test.ts`, `check.test.ts` |
| Output of a build or deploy that gives the model orders | It is marked as data. The model can only change files of this project, and the user can roll back. A deploy's output is only sent when a user asks for it, who sees it first (D97) | `ai/think.test.ts` |
| Output of a deploy that attacks the web app | It is cut to 4,000 characters, stripped of control sequences, and shown as text (D97) | `preview.test.tsx`, `deploy.test.ts` |
| An app fills the database, or floods it | Limits per app and environment on records, bytes, accounts and requests (D108) | `apps/api/test/app-data.test.ts` |
| Publishing without end | One build at a time per project and per runner, 10 a minute per user, 25 MB (D107) | `projects/publish.test.ts` |
| Sandboxes that never end | 30 minutes idle, 4 hours at most (D43). A delayed job ends them, a reconciler catches what it misses (D41), and pods end themselves after 250 minutes (D74) | `e2e/deploy.e2e.ts`, `e2e/journey.e2e.ts`, `reaper.test.ts` |
| A crash of the runner leaves orphans | Deploys start over, and what no session owns is removed | `e2e/resilience.e2e.ts` |

### Elevation of privilege

| Threat | Mitigation | Proof |
|---|---|---|
| Escaping the sandbox | Not root, read-only root, no capabilities, `no-new-privileges`, seccomp, no mounts. On Kubernetes also gVisor's own kernel and PSA `restricted` | `docker-hardening.test.ts`, `k8s-hardening.k8s.ts`, `k8s-cluster.k8s.ts` |
| A compromised runner takes over the host | It has no Docker socket. A proxy lets it touch only what is named like a sandbox, without host folders (D48, R1). On Kubernetes it may manage pods in one namespace, and nothing else | `e2e/deploy.e2e.ts`, `manifests.test.ts`, `k8s-cluster.k8s.ts` |
| A compromised runner reads the database or storage | It has no credentials for them, and no network to Postgres (D6, D49) | `e2e/deploy.e2e.ts` |
| Preview code acts on our page | The iframe has `sandbox`, and is on another site (D9). `allow-same-origin` is only safe because of that | `apps/web/test/preview.test.tsx` |

## Residual risks

Known, and accepted for v1.0. "Closes it" is what production needs.

| | Risk | Closes it |
|---|---|---|
| **R1** | **The Docker socket proxy cannot filter all options of a new container (D48).** A compromised runner could create a privileged one, and own the host. Docker sandboxes also share the host's kernel | Use Docker only for local work and CI. On Kubernetes, PSA `restricted` refuses privileged pods whoever asks, and gVisor has its own kernel (M8) |
| **R2** | **Previews share a parent domain (D55).** A script in one can set cookies for the parent, and so for all others ("cookie tossing"). Ours are safe through `__Host-` and the signature, but an app's own cookies are not | Put the preview domain on the [Public Suffix List](https://publicsuffix.org), and use a registrable domain that is not the web app's (D9) |
| **R3** | **On Kubernetes, sandboxes reach every public IPv4 address on port 443 (D71).** They can send data out, or attack others from our address. Our own secrets are not there to send. Docker is stricter, but even the npm registry can take data from someone who publishes to it | Run `infra/egress-proxy` in the cluster, and allow only it |
| **R4** | **Kubernetes has no limit on processes per pod (D73).** A fork bomb is held only by its memory limit, and could use up the node's process IDs | Set `podPidsLimit` in the kubelet of each sandbox node |
| **R5** | **Sandboxes can connect to every port of the preview proxy in Docker, `/metrics` included (D77).** Only the token protects it | A long random `METRICS_TOKEN`. On Kubernetes sandboxes have no route to it |
| **R6** | **The API believes `X-Forwarded-For` from any private address (D82).** Whoever reaches it directly from one can choose the address that limits count | The `NetworkPolicy` that lets only Nginx reach port 3000. It must be enforced, and a load balancer must append to the header |
| **R7** | **Access tokens cannot be revoked.** Signing out, or a reused refresh token, ends the session, but an access token works until it expires, for 15 minutes at most. Changes of membership are in force at once | Accepted. A list of revoked tokens in Redis would close it |
| **R8** | **A removed member can keep an open preview for up to an hour (D53)**, also if the app is deployed again, as its address stays (D103) | Accepted. Stopping the preview ends it |
| **R9** | **There is no audit log** of sign-ins, role changes and deletions beyond the service logs | Ship logs to storage that the services cannot change |
| **R10** | **Redis is shared by the API, the runner and the preview proxy, and Compose gives it no password.** Whoever takes over one of them can change preview routes, jobs and limits. That gives no access to Postgres or storage | A Redis user with an ACL for each service, and TLS |
| **R11** | **The control plane's own way out is not limited on Kubernetes.** The policies of the namespace `forge` are for incoming traffic only | Egress policies for the API, runner and preview proxy |
| **R12** | **Whoever has many email addresses gets many daily budgets.** Addresses are confirmed (D104), but free ones are easy to get | Set a budget for the whole service at the AI provider |
| **R13** | **Owners can learn whether an email has an account** by adding it, 10 times a minute | Invitations that look the same either way |
| **R14** | **Anybody can publish a page that imitates another site.** Nobody checks what is published (D107) | A way to report apps and take them offline, and a domain for them that is not ours |
| **R15** | **The model chooses who may use an app's data (D108).** If it picks `team` where `private` was meant, every signed-in visitor reads it | Accepted. The Data tab says in words who sees each collection |

## Before production

1. Kubernetes only, with `runsc` on the sandbox nodes and a network plugin that enforces policies. Run `pnpm test:k8s` against such a cluster (R1).
2. A separate registrable domain for previews, and another for published apps, both on the Public Suffix List (R2).
3. The egress proxy in the cluster (R3), and `podPidsLimit` on the nodes (R4).
4. TLS in front of Nginx and the preview proxy. The manifests have no Ingress.
5. Random values of your own for every secret. Those in `docker-compose.yml` are public. Keep `JWT_PRIVATE_KEY` in a secret manager.
6. Only Nginx reaches the API, and only the preview proxy reaches sandboxes (R6).
7. A real email service in `SMTP_URL`, with SPF, DKIM and DMARC for the domain of `EMAIL_FROM`, instead of Mailpit (D104).
8. Redis with ACLs and TLS (R10), egress policies for the control plane (R11).

## Running the proofs

```bash
docker compose up -d --build --wait
pnpm test                               # unit and integration, Docker sandboxes included
pnpm test:e2e security tenant-isolation # attacks from outside, and from inside a sandbox
pnpm test:k8s                           # gVisor, PSA and NetworkPolicy, on a local cluster
```
