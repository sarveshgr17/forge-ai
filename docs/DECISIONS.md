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

## D19: Any reuse of a refresh token revokes its family, even when two refreshes merely race

One request wins the race; the other counts as reuse, so both end up signed out. The web app must therefore refresh from one tab at a time (M7).

**Why:** The server cannot tell a second tab from a thief. A grace period would let a stolen token work for its length.

## D20: Refresh, reuse and logout lock the `User` row before reading the token

**Why:** Otherwise, revoking a family could miss a token that a concurrent refresh is adding to it.

## D21: Refresh tokens last 30 days from their last use

**Why:** Active users stay signed in. There is no absolute limit on a session, which is acceptable because reuse is detected.

## D22: The auth limit of 10 requests a minute per IP is counted separately for each route

Refresh allows 120, because every page load is one and an office can share an address.

**Why:** Reloading the page a few times calls refresh, and should not lock anyone out of login, nor out of the app. A refresh token is a long random value, so a higher limit helps nobody to guess one.

## D23: The path guard is the first `onRequest` hook, not a step before the router

It checks the raw URL and also rejects encoded slashes and double encoding. File paths therefore travel in queries and bodies, never in URL segments.

**Why:** It still runs before auth, rate limits and handlers, for unknown routes too, and keeps logging and the shared error body.

## D24: The Origin check allows writes that have no `Origin` header

**Why:** Browsers always send it on cross-origin writes. Requests without it come from non-browser clients such as Stripe webhooks.

## D25: API tests use a second database, named like the development one plus `_test`

It is created and migrated automatically and never emptied; tests use unique data instead. Object storage works the same way, with a bucket named like the development one plus `-test`.

**Why:** Development data is safe, and two test runs can overlap.

## D26: A route under `/api/projects` that does not declare a role stops the API from starting

The hook that signs the caller in and checks the role is attached automatically from `config.projectRole`. Non-members get 404 and members with too low a role get 403.

**Why:** A forgotten check fails at startup instead of leaking data. The 404 does not reveal which projects exist.

## D27: Member changes check the caller's role twice: at the route, and again under the project lock

**Why:** An owner demoted while their request is in flight could otherwise still remove others. File edits and restores are checked only at the route, because landing a few milliseconds after a demotion does no lasting harm.

## D28: Blobs are uploaded before the transaction, with `If-None-Match: *`

**Why:** A slow upload never holds the project lock, and a snapshot never points at a blob that is missing. The cost is an unreferenced blob when the commit then fails, which PLAN already accepts. Storage does the deduplication, so there is no race between checking and writing.

## D29: An unknown or foreign `baseSnapshotId` returns 409, but an unknown or foreign snapshot in the URL returns 404

**Why:** A base is only ever compared with the head, so any other value means the same thing to the client: reload. The snapshot being read or restored is looked up within its project.

## D30: File content is returned as text inside JSON, never as a raw response

Blobs are also stored as `application/octet-stream`.

**Why:** Project files are untrusted, and an HTML file served from the API or storage origin would run there. The cost is that v1.0 cannot store binary files.

## D31: The starter template pins its dependencies with an npm lockfile, outside the pnpm workspace

It is read once at startup, and is not linted with the rest of the repo.

**Why:** Sandboxes install with npm (D8), and the template must stand alone. Existing projects keep the template they started with.

## D32: The generation lock is a Redis key that expires after 30 seconds and is renewed every 10

Manual edits and restores look at it after taking the project's row lock. A turn takes the key first, then waits for the row lock once before it reads the head.

**Why:** After a crash the project is free again within 30 seconds, not when the reservation expires. The opposite order on the two sides leaves no gap: either the edit sees the turn, or the turn sees the edit. If Redis loses the key, the head's compare-and-swap (D2) still prevents a lost update.

## D33: A turn commits only if the model finished, or used all 10 steps

If the reply is cut off, blocked or left incomplete, or the quota runs out between steps, the turn is FAILED and its files are discarded.

**Why:** Same reason as D3. The step limit is the exception because SPEC 3.3 counts it as the end of a turn, and the result can be rolled back. The quota is only checked when the model wants another step, so a turn that just finished is never thrown away for it.

## D34: Each step reserves its estimated prompt plus the full 32,768 output tokens

Estimates count 3 bytes a token. A user with fewer tokens left than that gets 429 although the limit is not quite used up. Limits are 1 million tokens a day for FREE and 10 million for PRO (`billing/plans.ts`); SPEC gives no numbers.

**Why:** The provider enforces the output limit, so only an error in the prompt estimate can overshoot the quota.

## D35: A crashed turn is charged its whole reservation

**Why:** What it used is unknown, and charging nothing would make crashes free. The sweep does not change the user's total, because open reservations already count in full.

## D36: An interrupted step is charged if we ended the call, but not if the provider refused it

An abort, a timeout or a shutdown costs the prompt and the output so far, both estimated. A provider error before any output costs nothing.

**Why:** Providers bill a call that the client drops, but not one that they reject.

## D37: The user's role is checked again when a turn commits files

**Why:** Unlike a manual edit (D27), a turn can last 10 minutes, which is long enough for a removed member to still change the project.

## D38: Unfinished turns stay in the history that the model is sent, with a note that their files were discarded

**Why:** Otherwise the model would believe its own earlier claims about files that do not exist.

## D39: Without a Gemini key the API starts, and chat answers 503

**Why:** Everything else can be developed and tested without a key.

## D40: A deploy locks the user first, then the project

The user's row lock makes the sandbox cap hold when deploys run at once. The project's makes a redeploy replace exactly one sandbox.

**Why:** A quota reservation locks the user and then refers to the project. The opposite order here could deadlock with a chat by the same user.

## D41: Only the API ends a session, and it does so before the sandbox is removed

The reap job asks the API whether the time is up. If activity has extended it, the job is delayed again. Every minute the runner also compares its sandboxes with the live sessions and removes the rest.

**Why:** Deciding in one database update leaves no gap in which last-second activity is lost. The cost is that a slot is free a moment before its container is gone.

## D42: Redeploying replaces the project's sandbox, even at the cap, and the preview gets a new slug

**Why:** SPEC 3.4 does not say. Refusing would leave users at the cap unable to refresh a preview. The running preview is lost even if the new deploy then fails.

## D43: A sandbox ends 30 minutes after the last activity, and 4 hours after it was created at the latest

Pushed edits and preview traffic (D54) count as activity.

**Why:** SPEC gives the idle time but no maximum. Without one, a tab left open would keep a sandbox forever.

## D44: Deploy progress is read from Postgres; Redis only says when to look

A stream sends every step up to the current one, so a client can connect late or again. A session that was replaced, deleted or has expired ends its stream with `failed`.

**Why:** A lost Redis message then costs nothing, and there is no second copy of the state.

## D45: An edit pushes everything that changed since the last push, one push at a time

Edits made during a deploy are pushed when it is ready. A changed `package.json` or lockfile also runs `npm install`. AI turns and restores push too, once they are committed (D95).

**Why:** Sending single files could apply two quick edits in the wrong order.

## D46: Docker sandboxes need Docker 28 or later

Their networks are internal and use the `isolated` gateway mode, so the bridge has no address.

**Why:** On an ordinary internal network a sandbox can still reach the host through the bridge's address. Docker's default address pools allow about 30 networks, and so about that many sandboxes per machine.

## D47: A Docker sandbox keeps its files in memory: 640 MB for the project and 256 MB for `/tmp`

Both count towards its limit of 1.5 GB. Files arrive as a tar on the input of a command in the container, because Docker cannot copy into such a mount.

**Why:** Docker volumes have no size limit, so one project could fill the host's disk, and they would have to be cleaned up.

## D48: The socket proxy lets the runner touch only containers and networks that are named like a sandbox

It cannot read, enter or remove other containers, and it cannot mount host folders.

**Why:** Otherwise a compromised runner could read the API's credentials from its container. What remains: the proxy does not check the other options of a new container, so a compromised runner could still create a privileged one. The runner is trusted code, and production uses Kubernetes (M8).

## D49: Compose runs the API and the runner from simple images, and applies migrations when the API starts

Postgres is on a network that the runner is not on. Without a `JWT_PRIVATE_KEY`, each start of the API container makes its own, so access tokens end with it and clients must refresh. `sandbox-image` runs no container; it is there so that `up --build` builds the image.

**Why:** `docker compose up` works without a `.env`, and no private key is committed. M9 replaces the images and moves the migrations.

## D50: The dev server is told to accept its container name as a host name

The runner sets `__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS`, which Vite provides for hosting platforms.

**Why:** Vite answers 403 to unknown host names. The preview proxy must send this name, not the public one, as `Host`.

## D51: Runner and API tests use queues and container names of their own

**Why:** The Compose runner is up during `pnpm test`. It would take the tests' jobs, and remove their sandboxes as orphans.

## D52: Tickets are signed with a secret that the API and the preview proxy share, not with the API's JWT key

The proxy remembers each used ticket in Redis until it has expired. If Redis is down, it refuses tickets. The preview cookie is signed with the same secret but for another audience, so neither passes for the other.

**Why:** The proxy must sign cookies anyway, so a public key would not spare it a secret. Compose makes a new JWT key at each start (D49), which the proxy would have to follow.

## D53: The preview cookie lasts one hour and is not renewed by use

WebSockets are closed when the cookie that opened them ends. The web app must fetch a new ticket before then (M7).

**Why:** The proxy does not know who is still a member. This limits how long someone who was removed keeps the preview.

## D54: The proxy reports activity to the internal API, at most once a minute per sandbox, with a token that opens only that route

Requests with a valid cookie count, and so does anything the browser sends on a WebSocket. Vite's client sends a ping every 30 seconds, so an open tab keeps a sandbox until the 4-hour limit (D43).

**Why:** Keeping activity in Redis would bring back the gap that D41 closes. The proxy faces the internet, and with the runner's token it could read every project's files.

## D55: The preview cookie is called `__Host-forge_preview` on https, and `forge_preview` on http

The proxy also removes `Domain` from the cookies that apps set, and refuses requests whose `Origin` is not the preview itself.

**Why:** All previews share a parent domain, so one could plant cookies for another or send requests with the user's cookie. The prefix prevents planting, but not every browser accepts it on `http://localhost`. What remains: a script can still set cookies of other names for the parent domain. In production, that domain should be on the Public Suffix List.

## D56: The runner connects the preview proxy to the network of each sandbox

**Why:** Sandboxes have no other way in (D8), and need none. The costs: a sandbox can reach the proxy's port, where it needs a cookie like anyone else. If the proxy's container is recreated, not just restarted, running previews answer 502 until they are deployed again.

## D57: The proxy is written on `node:http`, without a proxy library

It passes on only WebSocket upgrades, opens a new connection for each request, and hides the user's IP address from the app.

**Why:** Most of the code is about what must not get through: cookies, forged headers, other protocols. A library would still leave that to us.

## D58: A Stripe event only says which customer to look at

We then list all of the customer's subscriptions while holding the row lock, and keep the best one: paid before unpaid before ended, then the newest. An event older than `lastStripeEventAt` is skipped, but one from the same second is not, because Stripe's times are in whole seconds.

**Why:** Refines D12. With only the event's own subscription, the end of an old one could overwrite a new one. The cost is a database connection held during a call to Stripe, for at most 8 seconds a call.

## D59: Checkout asks Stripe first whether the customer has a subscription, and answers 409 if so

**Why:** Our copy is behind until the webhook arrives, and a second click would sell a second subscription. What remains: two checkouts opened before either is paid. Stripe can prevent that with its setting that limits customers to one subscription.

## D60: The API does not start without Stripe keys unless `STRIPE_DISABLED=true`

Compose sets it by default. The billing page then still shows plan and usage; checkout, portal and webhook answer 503.

**Why:** A production deploy that lacks a key fails at once, instead of silently giving up on payments.

## D61: The API tests use at most 6 workers, and run after the small projects and before the runner's

**Why:** With a worker per core, a machine with 16 cores and 7 GB of memory froze for seconds at a time. Transactions then ran into Prisma's 5-second limit, and unrelated tests failed now and then. Fewer workers are also faster there.

## D62: Browser tabs share one lock for every request that changes the refresh cookie

Refresh, sign-in and sign-out run under a Web Lock. New access tokens go to the user's other tabs over a `BroadcastChannel`, and are only ever in memory. Without Web Locks, only the requests within one tab wait for each other.

**Why:** Completes D19. A `BroadcastChannel` cannot exclude anybody, so it is no substitute for the lock. Browsers only lack locks on pages without https, where the `Secure` cookie does not work either. What remains: a page that is closed during a refresh gives up the lock, and a page opened in that moment can end the session.

## D63: A manual edit is checked against the file that it started from, not only against the head

The editor remembers the file's hash. If the head moved but this file did not change, saving uses the new head. If the file did change, the user must choose: load the latest version, or save theirs over it.

**Why:** The API only compares heads (D2), so by itself it would report a conflict for a change to any other file, or let a client that simply sends the newest head overwrite this one.

## D64: Leaving a project stops its AI turn, after a question

**Why:** The server ends a turn when its client goes (D3), and each project's panels start afresh. Turns that go on without a client would need a way to join them again.

## D65: The preview gets a new ticket after 50 minutes, by loading it again

A preview is only opened once its tab has been looked at. AI turns and restores reach it like edits do (D95).

**Why:** The cookie lasts an hour (D53). Its WebSocket ends then anyway, upon which Vite's client reloads the page, so a hidden second frame would not save the app's state either. An open preview keeps its sandbox alive (D54), hence not before it is wanted.

## D66: Monaco comes without its language services

There is highlighting for the usual web languages, but no type checks or completions from TypeScript.

**Why:** The TypeScript service alone is 12 MB, and the build ran out of memory with it. Without the project's packages it would report every import as missing.

## D67: The web app and the API share an origin; Vite passes `/api` on

This holds for the dev server and in Compose, where `vite preview` serves the production build until M9 brings Nginx. Port 5173 is fixed, so stop the `web` container before starting the dev server.

**Why:** The refresh cookie is first-party and no CORS is needed. On any other port, the Origin check (D24) would refuse every write.

## D68: The browser of the end-to-end tests runs in Playwright's own Docker image

It joins the Compose network and finds the services there under their public names.

**Why:** Chromium needs system libraries that have to be installed as root, while Docker is needed anyway. The first run downloads the image, which is large.

## D69: React Router stays at 7, and Tailwind is configured in CSS

**Why:** React Router 8 needs React 19, and SPEC says 18. Tailwind 4 has its theme in `brand/tokens.css`, so there is no `tailwind.config.ts` as listed in PLAN.

## D70: On Kubernetes a sandbox is one pod and nothing else

One headless Service, `sandboxes`, gives every pod a host name of its own. The preview proxy uses that name.

**Why:** With a Service for each sandbox, a crash could leave one without the other, and the runner would need rights to Services too. The address of a pod is no target, because the cluster gives it to another pod later.

## D71: Sandboxes on Kubernetes can reach every public IPv4 address on port 443, not only the npm registry

Private, link-local, metadata and other reserved ranges are blocked, and so are all other ports and IPv6. DNS goes to the cluster's resolver only.

**Why:** PLAN and SPEC ask for a NetworkPolicy, which knows addresses but not names, and the registry's addresses change. So this is weaker than in Docker (D8): code in a sandbox can send data out, or call any public HTTPS service. The project's own files are all that it has to send. Running the proxy of `infra/egress-proxy` in the cluster would close this.

## D72: The runner hands over a pod only after it has seen that the pod is isolated

It waits until the pod can no longer connect to the Kubernetes API, and otherwise fails the deploy.

**Why:** Policies apply a moment after a pod starts. Some clusters accept them and never enforce them, which nothing else would reveal. The check covers one private address; `pnpm test:k8s` covers the ranges.

## D73: The files of a sandbox are in memory on Kubernetes too

They are `emptyDir` volumes of 640 MB and 256 MB, which count towards the memory limit of 1.5 GB. There is no limit on the number of processes.

**Why:** The size of a volume on disk is only checked now and then, by evicting the pod, while memory is full at once. Kubernetes sets the number of processes per node, not per pod (`podPidsLimit` of the kubelet), so nodes should set it.

## D74: A pod ends itself after 250 minutes

**Why:** This is for when both the reaper and the reconciler fail, so it must come after the longest session (D43). If `SANDBOX_MAX_LIFETIME_MINUTES` is raised above 240, `POD_DEADLINE_S` in the runner must grow with it.

## D75: Both providers share the commands that they run in a sandbox

Unpacking, installing, starting and waiting are in `providers/commands.ts`. A provider only says how to run a command.

**Why:** Otherwise a fix to one could be missed in the other. The names of deleted files now travel as input instead of as arguments, because Kubernetes puts arguments into a URL.

## D76: `pnpm test:k8s` uses the manifests of `infra/k8s`, moved to namespaces of its own, and the runner's own rights

It refuses clusters that are not on this machine, unless `K8S_TEST_CONTEXT` names the current context. A registry in Compose, on port 5001, hands the sandbox image to the cluster. It is not part of `pnpm test`.

**Why:** Tests as administrator, or with policies of their own, would not notice a mistake in the real ones. k3s does not see Docker's images, and importing them needs root.

## D77: `/metrics` needs a token of its own, even on ports that are not published

The API serves it on its internal listener, the runner and the preview proxy on port 9464. Without a `METRICS_TOKEN` it does not exist.

**Why:** Sandboxes share a network with the preview proxy (D56), and so reach every port of it. A port that is merely unpublished would show them our numbers. The runner's token would do, but Prometheus could then read every project.

## D78: Metrics are labelled by route pattern, model and outcome, never by user, project or sandbox

A stream counts with the time until it starts. `forge_sandboxes_active` comes from Postgres, so each API instance reports all of them: take the maximum, not the sum.

**Why:** IDs would make one series each, and end up with whoever sees Grafana. Streams that stay open for minutes would hide how fast everything else is.

## D79: Spans are made by hand, in `packages/telemetry`, and not by OpenTelemetry's automatic instrumentation

Jobs carry the trace in their data. Errors are recorded by type only. The public API and the preview proxy ignore the trace of the caller.

**Why:** Patching modules as they load is fragile with ESM and TypeScript run directly, and makes a span of each query. Messages can quote what a user wrote. The cost is that database calls do not show up on their own. A collector that is down loses spans, nothing else.

## D80: Closing the API also closes connections that Node would wait for

Node closes idle connections once, when closing starts. It then waits for those that have never sent a request, and for those whose last request ended later, for a minute or more. `lib/drain.ts` looks for both four times a second, and ends everything after 10 seconds. The process exits after 25 at the latest.

**Why:** After an aborted request, `fetch` opens a connection and sends nothing on it, and browsers do so in advance. One of those was enough for Docker to kill the API in the middle of its shutdown. A client whose request arrives in that quarter of a second sees a closed connection, as with any restart.

## D81: Migrations have an image of their own, `forge-migrate`, which runs before the API

Completes D49. In Compose it is a one-shot container, which `up --wait` accepts because the API waits for it to complete (compare D17). `packages/migrate` only lists what it installs, and `.pnpmfile.cjs` keeps the CLI from coming into the API's image as an optional peer of `@prisma/client`.

**Why:** Prisma's CLI is larger than the API, and all of the vulnerabilities that Trivy found in the API's image were in its dependencies. `pnpm-workspace.yaml` overrides two of them, `effect` and `mysql2`; remove that once Prisma asks for fixed versions.

## D82: Nginx serves the web app and passes on `/api`; the API believes `X-Forwarded-For` from private addresses

Completes D67. Nginx adds the address that it sees to the header, and the API takes the last one that is not private.

**Why:** Behind a proxy all users would otherwise share one address, and so the 10 sign-ins a minute. This also works with a load balancer in front. It means that nothing else may reach the API: on Kubernetes, a NetworkPolicy now lets in Nginx alone. What remains: clients that have private addresses themselves can choose the address that they are counted under.

## D83: The load test uses a stand-in for Google's API, not a fake model inside ours

`k6/compose.yml` points the API at `scripts/fake-gemini.ts` with `GOOGLE_GENERATIVE_AI_BASE_URL`. The test makes sure of that with a single message before it starts.

**Why:** The images that are tested are those that ship, and there is no switch in them that could turn off the real model by mistake. The cost is that the time to the first token says what we add, not what users wait.

## D84: Each API instance has up to 30 database connections in Compose and on Kubernetes

**Why:** In the load test, requests queued for the driver's default of 10 while the process still had time to spare. Postgres allows 100 in all, so more than three instances need a smaller pool, or a pooler.

## D85: CI runs Trivy from its image, pinned by digest, and fails on HIGH and CRITICAL only if there is a fix

Actions are pinned to commits.

**Why:** Tags can be moved, and those of Trivy's own action once were. Debian lists many vulnerabilities that nobody can fix yet, which would make CI fail for good.

## D86: Nginx refuses unsafe paths that do not lead to the API

Such a path gets 400 by the same rule as the API's own guard (D23). Paths under `/api` still arrive as they were sent, and the API refuses them.

**Why:** Nginx tidies up a path before it picks a location, so `/api/../metrics` led to the web app's page with status 200. Nothing leaked, but a scan or a test could not tell that from a success.

## D87: The end-to-end tests that need the AI start a second API, whose model is a stand-in

It has its own Nginx, and shares the images, database, queues and runner of Compose. The E2E files run one after another. If Docker does not open the host port of that Nginx, though it answers inside its container, another one is started, three at most.

**Why:** `docker compose up` stays all that the tests need, and they cannot spend money, whatever key is in `.env`. The tests also know this API's signing key, which forging tokens properly takes, and can kill it. `resilience.e2e.ts` kills the runner that all files use, so they cannot run side by side. Docker Desktop once left such a port closed for a minute. Waiting longer would not have helped, and trying again whatever the reason would hide an Nginx that is broken.

## D88: How a user has arranged the app is kept in memory, and lost on a reload

This is the theme, pinned and recently viewed projects, the sidebar, the list view and the width of the chat. The theme follows the device until the user picks another.

**Why:** `localStorage` and `sessionStorage` are banned in the web app, so that no token ever ends up there, and an exception for harmless values would weaken the lint rule that makes sure of it. The end-to-end tests also check that the refresh cookie is the only one. To make these last, they belong in the API, per user.

## D89: A prompt travels from the landing page to the chat in the router's state

A visitor can type it before they have an account. Sign-up hands it on, the dashboard creates the project, and the workspace sends it as the first message. Each page takes it out of the history before it acts.

**Why:** It needs no storage and no endpoint for prompts of strangers, and a reload cannot create a second project or spend tokens twice. The cost is that a visitor who closes the tab before signing up loses it.

## D90: The web app offers no link that opens a preview in a tab of its own

**Why:** The code in a preview is not trusted. In the workspace, the `sandbox` of its frame keeps it from moving the user's tab elsewhere, or from opening pop-ups. A tab of its own would have none of that.

## D91: The look is a warm neutral with a colour gradient, not the cool blue of SPEC

Blue remains the colour of what is selected. The mark is an F shaped like a hearth with an ember in it. Its gradient, and nearly all others, run from periwinkle blue through lavender to rose, and the ember is blush. Only the backdrop, the mark and a few accents have a gradient; buttons, inputs and page backgrounds have none. The backdrop has its own set for each theme (`--glow-*`): pale at the edge on light, dark at the edge on dark, because the headline is over that edge. All colours are in `brand/tokens.css`, for light and dark.

An avatar is one flat colour, picked by the email, so an account looks the same everywhere and in both themes. Project thumbnails and template drawings are neutral, stone on light and smoked charcoal on dark, with shapes in greys (`--wire-*`), so that they do not compete with the brand. Their backgrounds have a pair for each theme, kept next to what it belongs to, and `brand/duotone.ts` hands both pairs to CSS, which picks one. Surfaces that are dark in both themes, such as the footer, have the class `dark`, so they use the dark theme's tokens. The closing banner of the landing page has it on its backdrop only, because the prompt box in it follows the theme.

**Why:** The owner of the project asked for this design after SPEC was written.

## D92: The AI's thinking is shown while a turn runs, and never saved

Gemini's thought summaries stream as `reasoning` events. They are not stored, logged, or included in later turns' history. Tool names, paths and steps are saved, so the rest of the timeline survives a reload.

**Why:** Summaries help users follow a turn, but are not part of the answer, and saving them would keep text that nobody reviewed. The costs: thinking is gone after a reload; the time-to-first-token metric now counts the first thought, so it drops without replies being faster; and an interrupted step's thinking is estimated from its summary, which is shorter than what Google bills.

## D93: A turn that ends at the step limit is saved, and the user and the model are told

The model is told the limit and asked to do several things in a step. If the last allowed step still used tools, the chat says that the work may be unfinished, and so does the history of the next turn. This is worked out from the `step` of the saved tool calls, so older turns, which have none, show nothing.

**Why:** The work is kept (D33), but it looked like a success: an app whose new components were never connected showed only the starter page. The limit stays at 10, because more steps cost more tokens. It is not stored as a status of its own, which would take a migration; the cost is that turns saved before a change of the limit are judged by the new one.

## D94: In a message that thinks, the server builds the app before it is saved

Think is a choice per message. The model then thinks harder (`reasoning: "high"`) and may take 20 steps. When it finishes and files have changed, the API stores them without a snapshot, and the runner runs `npm install` and `npm run build` in a sandbox that lives only for this. If that fails, the model gets the last 4,000 characters of the output and up to two tries to fix it. All of it is one turn: one snapshot, one reservation, one charge.

- FREE has 3 of these messages a UTC day, PRO any number, and each user one at a time. One that fails does not count; one that is stopped does.
- One may use 300,000 tokens, the reserve for its next step included. No fix starts after 6 minutes, and none goes on after 8, because the turn ends at 10.
- If the app still does not build, or a limit is reached, the work is saved with a warning, and the next turn is told. If the provider fails during a fix, the turn fails and nothing is saved, as in D33.
- If no runner answers in 2 minutes (`CHECK_TIMEOUT_SECONDS`), or our side fails, the work is saved as not checked. A connection to npm that drops three times is on our side too.
- A check lives in Redis for as long as somebody waits for it. It has no `SandboxSession`, no route, and does not count towards the 2 previews. The runner does two at once, in a queue of their own.

**Why:** If checking were a tool, the model could skip it, and deciding would cost tokens. The build costs none, but fixes do, so the user decides, and every reply shows what it cost. Broken work is saved because the user has paid for it and can go on from there; it can also be rolled back. The costs: a check takes about as long as starting a preview, and it needs capacity for two more sandboxes on each runner. It finds what stops a build, and not a page that is blank or a button that does nothing.

## D95: A committed AI turn or restore is pushed to the running preview

It uses the same push as a manual edit (D45), after the commit and before the client hears of the snapshot. Nothing that is still staged is pushed.

**Why:** SPEC 3.2 only asked for manual edits, but a preview that ignores what the AI has just built looks broken. The cost: if the push itself fails, for example because npm refuses a new dependency, the panel does not say so. Vite then shows the missing import in the preview, and "Deploy again" gives the full error.

## D96: Any editor can stop the project's preview

`DELETE /deploy` ends the live session, also one that is still starting, and then has the sandbox removed (D41). It answers 204 if there is none. The refusal at the cap names the projects whose previews are running.

**Why:** With a cap of two, the only way to free a place was to wait 30 minutes or delete a project. It takes no user lock (D40), because it only ever frees a place.

## D97: A failed deploy shows what the app printed, but only if the app is what failed

The runner reports the last 4,000 characters of `npm install` or of the dev server. The API keeps them in Redis for an hour and sends them with the `failed` event. The web app shows them as text and offers editors "Fix with AI", which sends them as an ordinary chat message. If npm could not be reached, or did not finish in time, the code is `NETWORK_FAILED`: there is no output and no such button, and the message says that the connection is the reason.

**Why:** "npm install failed" does not help anybody to repair it. Sending a lost connection to the AI would spend tokens on an app that has no fault. Redis rather than a column, because the text matters for minutes; if it is lost, the message is still there. An install that hangs in a script of the app's own is wrongly put down to the connection.

## D98: A step of the model that goes silent starts over, up to twice

Silent means no output for 60 seconds (`AI_SILENCE_SECONDS`), then 120 and 180 on the next tries, and one stage longer in a message that thinks. The steps that had finished stay. What the silent one had sent is undone, in the changeset and, by `event: retry`, in the browser. After the third time the turn fails as before, except during a fix (D94), where the work is saved with a warning.

**Why:** The provider sometimes stops in the middle, and a turn then hung for 10 minutes and lost everything. The time grows because Gemini sends a file in one piece, so a long one is also silent while it is written. Each try is charged by an estimate, as the provider bills calls that we end (D36).
