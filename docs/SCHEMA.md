# Forge.ai: Database Schema

PostgreSQL 17 through Prisma 7.10.1. The schema has 17 models, 29 foreign keys and 5 partial indexes.

## `apps/api/prisma/schema.prisma`

```prisma
generator client {
  provider        = "prisma-client"
  output          = "../src/generated/prisma"
  previewFeatures = ["partialIndexes"]
}

datasource db {
  provider = "postgresql"
}

enum ProjectRole {
  OWNER
  EDITOR
  VIEWER
}

enum SnapshotSource {
  SEED
  AI
  MANUAL
  RESTORE
}

enum ChatRole {
  USER
  ASSISTANT
}

enum TurnStatus {
  COMPLETED
  ABORTED
  FAILED
}

enum UsageOutcome {
  COMPLETED
  ABORTED
  FAILED
  EXPIRED // settled by the sweep after an API crash
}

enum Plan {
  FREE
  PRO
}

enum SubscriptionStatus {
  ACTIVE
  TRIALING
  PAST_DUE
  UNPAID
  PAUSED
  INCOMPLETE
  INCOMPLETE_EXPIRED
  CANCELED
}

enum SandboxProviderKind {
  DOCKER
  K8S
}

enum SandboxStatus {
  QUEUED
  PROVISIONING
  SYNCING
  INSTALLING
  READY
  FAILED // terminal
  STOPPED // terminal: replaced, stopped by a user, or project deleted
  EXPIRED // terminal: reaped after its TTL
}

enum EmailTokenKind {
  VERIFY_EMAIL
  CHANGE_EMAIL
  RESET_PASSWORD
}

enum PublicationStatus {
  QUEUED
  BUILDING
  READY
  FAILED
}

/// Previews and published apps never see each other's data.
enum AppEnvironment {
  PREVIEW
  LIVE
}

model User {
  id              String    @id @default(uuid(7)) @db.Uuid
  email           String    @unique @db.VarChar(254) // CHECK: lowercase
  name            String    @db.VarChar(50)
  passwordHash    String
  // The default is for accounts from before addresses were verified. Signing up sets it to null.
  emailVerifiedAt DateTime? @default(now()) @db.Timestamptz(3)
  preferences     Json? // theme, layout and pinned projects
  createdAt       DateTime  @default(now()) @db.Timestamptz(3)
  updatedAt       DateTime  @updatedAt @db.Timestamptz(3)

  refreshTokens RefreshToken[]
  emailTokens   EmailToken[]
  publications  Publication[]
  memberships   ProjectMember[]
  snapshots     ProjectSnapshot[]
  messages      ChatMessage[]
  usageLogs     UsageLog[]
  subscription  Subscription?
  sandboxes     SandboxSession[]
}

/// One row per issued token. Only the SHA-256 of the token is stored.
model RefreshToken {
  id           String    @id @default(uuid(7)) @db.Uuid
  userId       String    @db.Uuid
  familyId     String    @db.Uuid // one family per login
  tokenHash    String    @unique @db.Char(64)
  replacedById String?   @unique @db.Uuid
  expiresAt    DateTime  @db.Timestamptz(3)
  revokedAt    DateTime? @db.Timestamptz(3)
  createdAt    DateTime  @default(now()) @db.Timestamptz(3)

  user       User          @relation(fields: [userId], references: [id], onDelete: Cascade)
  replacedBy RefreshToken? @relation("Rotation", fields: [replacedById], references: [id], onDelete: SetNull)
  replaces   RefreshToken? @relation("Rotation")

  @@index([userId])
  @@index([familyId])
  @@index([expiresAt])
}

/// A link that was sent by email. Works once. Only the SHA-256 of the token is stored.
model EmailToken {
  id        String         @id @default(uuid(7)) @db.Uuid
  userId    String         @db.Uuid
  kind      EmailTokenKind
  email     String         @db.VarChar(254) // where it was sent, and for CHANGE_EMAIL the new address
  tokenHash String         @unique @db.Char(64)
  expiresAt DateTime       @db.Timestamptz(3)
  createdAt DateTime       @default(now()) @db.Timestamptz(3)

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([userId, kind])
  @@index([expiresAt])
}

model Project {
  id                String   @id @default(uuid(7)) @db.Uuid
  name              String   @db.VarChar(100)
  headSnapshotId    String?  @db.Uuid // null only inside the creating transaction
  previewSlug       String?  @unique @db.Char(24) // the address of its previews, from the first one on
  siteName          String?  @unique @db.VarChar(63) // the address of the published app, once it had one
  livePublicationId String?  @unique @db.Uuid // null while nothing is published
  createdAt         DateTime @default(now()) @db.Timestamptz(3)
  updatedAt         DateTime @updatedAt @db.Timestamptz(3)

  // Composite: the head must belong to this project.
  headSnapshot ProjectSnapshot? @relation("Head", fields: [id, headSnapshotId], references: [projectId, id], onDelete: NoAction, onUpdate: NoAction)

  members         ProjectMember[]
  snapshots       ProjectSnapshot[] @relation("ProjectSnapshots")
  messages        ChatMessage[]
  usageLogs       UsageLog[]
  sandboxes       SandboxSession[]
  publications    Publication[]     @relation("ProjectPublications")
  livePublication Publication?      @relation("Live", fields: [livePublicationId], references: [id], onDelete: SetNull)
  appUsers        AppUser[]
  appRecords      AppRecord[]

  @@unique([id, headSnapshotId])
}

model ProjectMember {
  projectId String      @db.Uuid
  userId    String      @db.Uuid
  role      ProjectRole
  createdAt DateTime    @default(now()) @db.Timestamptz(3)
  updatedAt DateTime    @updatedAt @db.Timestamptz(3)

  project Project @relation(fields: [projectId], references: [id], onDelete: Cascade)
  user    User    @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@id([projectId, userId])
  @@index([userId])
}

/// Immutable once committed.
model ProjectSnapshot {
  id             String         @id @default(uuid(7)) @db.Uuid
  projectId      String         @db.Uuid
  version        Int
  source         SnapshotSource
  parentId       String?        @db.Uuid
  restoredFromId String?        @db.Uuid
  authorId       String?        @db.Uuid
  createdAt      DateTime       @default(now()) @db.Timestamptz(3)

  project      Project          @relation("ProjectSnapshots", fields: [projectId], references: [id], onDelete: Cascade)
  author       User?            @relation(fields: [authorId], references: [id], onDelete: SetNull)
  parent       ProjectSnapshot? @relation("Parent", fields: [projectId, parentId], references: [projectId, id], onDelete: NoAction, onUpdate: NoAction)
  restoredFrom ProjectSnapshot? @relation("RestoredFrom", fields: [projectId, restoredFromId], references: [projectId, id], onDelete: NoAction, onUpdate: NoAction)

  children     ProjectSnapshot[] @relation("Parent")
  restores     ProjectSnapshot[] @relation("RestoredFrom")
  headOf       Project?          @relation("Head")
  files        SnapshotFile[]
  messages     ChatMessage[]
  sandboxes    SandboxSession[]
  publications Publication[]

  @@unique([projectId, version])
  @@unique([projectId, id]) // target of the composite foreign keys
  @@index([projectId, parentId])
  @@index([projectId, restoredFromId])
  @@index([authorId])
}

/// Content lives in S3 at blobs/<sha256>.
model SnapshotFile {
  snapshotId String @db.Uuid
  path       String @db.VarChar(512)
  sha256     String @db.Char(64)
  sizeBytes  Int

  snapshot ProjectSnapshot @relation(fields: [snapshotId], references: [id], onDelete: Cascade)

  @@id([snapshotId, path])
  @@index([sha256])
}

model ChatMessage {
  id         String     @id @default(uuid(7)) @db.Uuid
  projectId  String     @db.Uuid
  turnId     String     @db.Uuid // shared by the user and assistant messages of one turn
  seq        Int
  role       ChatRole
  status     TurnStatus
  content    String
  toolCalls  Json? // assistant only: tool names, paths, outcomes and steps, and build checks, not file bodies
  authorId   String?    @db.Uuid // null for assistant messages
  snapshotId String?    @db.Uuid // assistant only: snapshot this turn produced
  createdAt  DateTime   @default(now()) @db.Timestamptz(3)

  project  Project          @relation(fields: [projectId], references: [id], onDelete: Cascade)
  author   User?            @relation(fields: [authorId], references: [id], onDelete: SetNull)
  snapshot ProjectSnapshot? @relation(fields: [projectId, snapshotId], references: [projectId, id], onDelete: NoAction, onUpdate: NoAction)

  @@unique([projectId, seq])
  @@unique([turnId, role])
  @@index([projectId, snapshotId])
  @@index([authorId])
}

/// Quota ledger. One row per AI turn: reserved first, settled exactly once.
model UsageLog {
  id               String        @id @default(uuid(7)) @db.Uuid
  userId           String        @db.Uuid
  projectId        String?       @db.Uuid
  turnId           String        @unique @db.Uuid
  model            String        @db.VarChar(100)
  usageDate        DateTime      @db.Date // UTC day the reservation counts against
  reservedTokens   Int
  promptTokens     Int           @default(0)
  completionTokens Int           @default(0) // excludes thinking
  thinkingTokens   Int           @default(0)
  chargedTokens    Int           @default(0) // prompt + completion + thinking
  isEstimated      Boolean       @default(false)
  isThink          Boolean       @default(false) // counts against the daily think messages
  outcome          UsageOutcome? // null while reserved
  expiresAt        DateTime      @db.Timestamptz(3)
  settledAt        DateTime?     @db.Timestamptz(3)
  createdAt        DateTime      @default(now()) @db.Timestamptz(3)

  user    User     @relation(fields: [userId], references: [id], onDelete: Cascade)
  project Project? @relation(fields: [projectId], references: [id], onDelete: SetNull)

  @@index([userId, usageDate])
  @@index([projectId])
  @@index([expiresAt], where: { settledAt: null }, map: "UsageLog_unsettled_expiresAt_idx")
}

/// Created with plan FREE at signup.
model Subscription {
  id                   String             @id @default(uuid(7)) @db.Uuid
  userId               String             @unique @db.Uuid
  plan                 Plan               @default(FREE)
  status               SubscriptionStatus @default(ACTIVE)
  stripeCustomerId     String?            @unique @db.VarChar(255)
  stripeSubscriptionId String?            @unique @db.VarChar(255)
  stripePriceId        String?            @db.VarChar(255)
  currentPeriodEnd     DateTime?          @db.Timestamptz(3)
  cancelAtPeriodEnd    Boolean            @default(false)
  lastStripeEventAt    DateTime?          @db.Timestamptz(3)
  createdAt            DateTime           @default(now()) @db.Timestamptz(3)
  updatedAt            DateTime           @updatedAt @db.Timestamptz(3)

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)
}

/// Live while endedAt is null.
model SandboxSession {
  id           String              @id @default(uuid(7)) @db.Uuid
  projectId    String              @db.Uuid
  snapshotId   String              @db.Uuid // last snapshot synced into the sandbox
  userId       String              @db.Uuid // who deployed; the cap counts against them
  provider     SandboxProviderKind
  providerRef  String?             @db.VarChar(255) // container ID or pod name
  slug         String              @db.Char(24) // the project's, so its sessions share it
  jobId        String              @unique @db.VarChar(64)
  status       SandboxStatus       @default(QUEUED)
  errorCode    String?             @db.VarChar(64)
  lastActiveAt DateTime            @default(now()) @db.Timestamptz(3)
  expiresAt    DateTime            @db.Timestamptz(3)
  readyAt      DateTime?           @db.Timestamptz(3)
  endedAt      DateTime?           @db.Timestamptz(3)
  createdAt    DateTime            @default(now()) @db.Timestamptz(3)

  project  Project         @relation(fields: [projectId], references: [id], onDelete: Cascade)
  snapshot ProjectSnapshot @relation(fields: [projectId, snapshotId], references: [projectId, id], onDelete: NoAction, onUpdate: NoAction)
  user     User            @relation(fields: [userId], references: [id], onDelete: Restrict)

  @@unique([projectId], where: { endedAt: null }, map: "SandboxSession_one_live_per_project_key")
  @@index([slug])
  @@index([userId], where: { endedAt: null }, map: "SandboxSession_live_userId_idx")
  @@index([expiresAt], where: { endedAt: null }, map: "SandboxSession_live_expiresAt_idx")
  @@index([projectId, snapshotId])
}

/// One build of an app for the public. The project says which one is live.
model Publication {
  id         String            @id @default(uuid(7)) @db.Uuid
  projectId  String            @db.Uuid
  snapshotId String            @db.Uuid
  userId     String?           @db.Uuid
  status     PublicationStatus @default(QUEUED)
  error      String? // what the build printed, or why it could not run
  createdAt  DateTime          @default(now()) @db.Timestamptz(3)
  endedAt    DateTime?         @db.Timestamptz(3)

  project  Project         @relation("ProjectPublications", fields: [projectId], references: [id], onDelete: Cascade)
  liveIn   Project?        @relation("Live")
  snapshot ProjectSnapshot @relation(fields: [projectId, snapshotId], references: [projectId, id], onDelete: NoAction, onUpdate: NoAction)
  user     User?           @relation(fields: [userId], references: [id], onDelete: SetNull)
  files    PublishedFile[]

  @@unique([projectId], where: { endedAt: null }, map: "Publication_one_open_per_project_key")
  @@index([projectId, snapshotId])
  @@index([userId])
}

/// What the build produced. Content lives in S3 like that of SnapshotFile.
model PublishedFile {
  publicationId String @db.Uuid
  path          String @db.VarChar(512)
  sha256        String @db.Char(64)
  sizeBytes     Int

  publication Publication @relation(fields: [publicationId], references: [id], onDelete: Cascade)

  @@id([publicationId, path])
  @@index([sha256])
}

/// Somebody who signed up in an app that was built here. Not one of our users.
model AppUser {
  id           String         @id @default(uuid(7)) @db.Uuid
  projectId    String         @db.Uuid
  environment  AppEnvironment
  email        String         @db.VarChar(254)
  name         String         @db.VarChar(50)
  passwordHash String
  createdAt    DateTime       @default(now()) @db.Timestamptz(3)

  project  Project      @relation(fields: [projectId], references: [id], onDelete: Cascade)
  sessions AppSession[]
  records  AppRecord[]

  @@unique([projectId, environment, email])
}

/// Only the SHA-256 of the token is stored.
model AppSession {
  id        String   @id @default(uuid(7)) @db.Uuid
  appUserId String   @db.Uuid
  tokenHash String   @unique @db.Char(64)
  expiresAt DateTime @db.Timestamptz(3)
  createdAt DateTime @default(now()) @db.Timestamptz(3)

  user AppUser @relation(fields: [appUserId], references: [id], onDelete: Cascade)

  @@index([appUserId])
  @@index([expiresAt])
}

/// One item of a collection in an app. Who may see it is in the project's forge.data.json.
model AppRecord {
  id          String         @id @default(uuid(7)) @db.Uuid
  projectId   String         @db.Uuid
  environment AppEnvironment
  collection  String         @db.VarChar(64)
  ownerId     String?        @db.Uuid // null if nobody was signed in
  data        Json
  sizeBytes   Int
  createdAt   DateTime       @default(now()) @db.Timestamptz(3)
  updatedAt   DateTime       @updatedAt @db.Timestamptz(3)

  project Project  @relation(fields: [projectId], references: [id], onDelete: Cascade)
  owner   AppUser? @relation(fields: [ownerId], references: [id], onDelete: Cascade)

  @@index([projectId, environment, collection, id])
  @@index([ownerId])
}

/// Content that nothing referred to when it was last looked for. Deleted a day later, unless it
/// was stored again since.
model UnusedBlob {
  sha256   String   @id @db.Char(64)
  markedAt DateTime @default(now()) @db.Timestamptz(3)

  @@index([markedAt])
}
```

## `apps/api/prisma.config.ts`

Prisma 7 reads the connection URL from here and does not load `.env` itself.

```ts
import { join } from "node:path";
import { config } from "dotenv";
import { defineConfig, env } from "prisma/config";

// The only .env is at the repo root, but Prisma runs from apps/api.
config({ path: join(import.meta.dirname, "../../.env"), quiet: true });

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: { url: env("DATABASE_URL") },
});
```

At runtime the client uses the `PrismaPg` driver adapter.

## CHECK constraints

The [SQL migrations](../apps/api/prisma/migrations) define the CHECK constraints that Prisma cannot express. The API's `constraints.test.ts` verifies them against Postgres.

## What happens on delete

| Deleted | Removed with it | Kept |
|---|---|---|
| Project | Members, snapshots, files, messages, sandbox sessions, publications, and the data and accounts of its app | `UsageLog` rows, with `projectId` set to null, so deleting a project does not reset the quota |
| Forge account | Refresh and email tokens, memberships, subscription, usage, solely owned projects and all sessions deployed by the user | Shared projects with files and history intact. Snapshot and message `authorId` and publication `userId` become null |
| Account of an app's user | Their sessions and records | Nothing |
| Snapshot in use as head, parent, restore source, message link or sandbox source | Refused by the database | Everything |

The API captures live session IDs and slugs before deleting a project. Deletion cascades to its sessions. After commit the API queues sandbox removal and the runner reconciles missed jobs (D41). Shared blobs are collected separately (D106).

Account deletion follows the same sequence for solely owned projects. On surviving projects the API explicitly deletes the departing user's live and historical sessions before deleting the user because the deployer foreign key restricts deletion. Only live sessions need cleanup. Other members keep their previews and inherit no sessions (D114).

## Rules the database enforces

| Rule | How |
|---|---|
| A project's head, parents, restore sources, message links and sandboxes stay within that project | Composite foreign keys on `(projectId, id)` |
| No two snapshots share a version | Unique `(projectId, version)` |
| At most one live sandbox per project | Partial unique index where `endedAt` is null |
| Each AI turn is charged once | Unique `turnId`, and `settledAt` and `outcome` are set together |
| A turn that did not complete never links to a snapshot | `ChatMessage_snapshot_check` |
| A finished sandbox always has an end time, and a live one never does | `SandboxSession_ended_check` |

## Rules the application enforces

Each needs a row lock (`SELECT ... FOR UPDATE`) in the same transaction, and each has a concurrency test.

| Rule | Lock | Milestone |
|---|---|---|
| At least one OWNER per project | `Project` | M3 |
| Next snapshot `version` and message `seq`; head compare-and-swap | `Project` | M3, M4 |
| Daily token quota | `User` | M4 |
| At most 2 live sandboxes per user | `User` | M5 |
| Stripe state is refetched and written in order | `Subscription` | M6 |
| At most 100 owned projects | `User` | D101 |
| One build for publishing at a time, and one live publication | `Project` | D107 |
| Limits on records, bytes and accounts of an app | Advisory lock on project and environment | D108 |

Other application rules:
- Passwords are 10–72 characters. The database sees only the hash.
- `headSnapshotId` is null only while the project is being created.
- Snapshots and their files are never updated after commit.
- Expired `RefreshToken`, `EmailToken` and `AppSession` rows, and unused blobs, are removed by an hourly job (D106).

## Quota query

Unsettled rows count at their reserved amount, and settled rows at the charged amount:

```sql
SELECT COALESCE(SUM(CASE WHEN "settledAt" IS NULL THEN "reservedTokens" ELSE "chargedTokens" END), 0)
FROM "UsageLog"
WHERE "userId" = $1 AND "usageDate" = (now() AT TIME ZONE 'UTC')::date;
```

`completionTokens` excludes thinking. In AI SDK v7 terms it is `outputTokens` minus `outputTokenDetails.reasoningTokens`, so thinking is not charged twice.
