-- CreateEnum
CREATE TYPE "ProjectRole" AS ENUM ('OWNER', 'EDITOR', 'VIEWER');

-- CreateEnum
CREATE TYPE "SnapshotSource" AS ENUM ('SEED', 'AI', 'MANUAL', 'RESTORE');

-- CreateEnum
CREATE TYPE "ChatRole" AS ENUM ('USER', 'ASSISTANT');

-- CreateEnum
CREATE TYPE "TurnStatus" AS ENUM ('COMPLETED', 'ABORTED', 'FAILED');

-- CreateEnum
CREATE TYPE "UsageOutcome" AS ENUM ('COMPLETED', 'ABORTED', 'FAILED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "Plan" AS ENUM ('FREE', 'PRO');

-- CreateEnum
CREATE TYPE "SubscriptionStatus" AS ENUM ('ACTIVE', 'TRIALING', 'PAST_DUE', 'UNPAID', 'PAUSED', 'INCOMPLETE', 'INCOMPLETE_EXPIRED', 'CANCELED');

-- CreateEnum
CREATE TYPE "SandboxProviderKind" AS ENUM ('DOCKER', 'K8S');

-- CreateEnum
CREATE TYPE "SandboxStatus" AS ENUM ('QUEUED', 'PROVISIONING', 'SYNCING', 'INSTALLING', 'READY', 'FAILED', 'STOPPED', 'EXPIRED');

-- CreateTable
CREATE TABLE "User" (
    "id" UUID NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "name" VARCHAR(50) NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefreshToken" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "familyId" UUID NOT NULL,
    "tokenHash" CHAR(64) NOT NULL,
    "replacedById" UUID,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "revokedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RefreshToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Project" (
    "id" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "headSnapshotId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Project_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProjectMember" (
    "projectId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "role" "ProjectRole" NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ProjectMember_pkey" PRIMARY KEY ("projectId","userId")
);

-- CreateTable
CREATE TABLE "ProjectSnapshot" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "source" "SnapshotSource" NOT NULL,
    "parentId" UUID,
    "restoredFromId" UUID,
    "authorId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProjectSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SnapshotFile" (
    "snapshotId" UUID NOT NULL,
    "path" VARCHAR(512) NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "sizeBytes" INTEGER NOT NULL,

    CONSTRAINT "SnapshotFile_pkey" PRIMARY KEY ("snapshotId","path")
);

-- CreateTable
CREATE TABLE "ChatMessage" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "turnId" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "role" "ChatRole" NOT NULL,
    "status" "TurnStatus" NOT NULL,
    "content" TEXT NOT NULL,
    "toolCalls" JSONB,
    "authorId" UUID,
    "snapshotId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChatMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UsageLog" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "projectId" UUID,
    "turnId" UUID NOT NULL,
    "model" VARCHAR(100) NOT NULL,
    "usageDate" DATE NOT NULL,
    "reservedTokens" INTEGER NOT NULL,
    "promptTokens" INTEGER NOT NULL DEFAULT 0,
    "completionTokens" INTEGER NOT NULL DEFAULT 0,
    "thinkingTokens" INTEGER NOT NULL DEFAULT 0,
    "chargedTokens" INTEGER NOT NULL DEFAULT 0,
    "isEstimated" BOOLEAN NOT NULL DEFAULT false,
    "outcome" "UsageOutcome",
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "settledAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UsageLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Subscription" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "plan" "Plan" NOT NULL DEFAULT 'FREE',
    "status" "SubscriptionStatus" NOT NULL DEFAULT 'ACTIVE',
    "stripeCustomerId" VARCHAR(255),
    "stripeSubscriptionId" VARCHAR(255),
    "stripePriceId" VARCHAR(255),
    "currentPeriodEnd" TIMESTAMPTZ(3),
    "cancelAtPeriodEnd" BOOLEAN NOT NULL DEFAULT false,
    "lastStripeEventAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Subscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SandboxSession" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "snapshotId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "provider" "SandboxProviderKind" NOT NULL,
    "providerRef" VARCHAR(255),
    "slug" CHAR(24) NOT NULL,
    "jobId" VARCHAR(64) NOT NULL,
    "status" "SandboxStatus" NOT NULL DEFAULT 'QUEUED',
    "errorCode" VARCHAR(64),
    "lastActiveAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "readyAt" TIMESTAMPTZ(3),
    "endedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SandboxSession_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "RefreshToken_tokenHash_key" ON "RefreshToken"("tokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "RefreshToken_replacedById_key" ON "RefreshToken"("replacedById");

-- CreateIndex
CREATE INDEX "RefreshToken_userId_idx" ON "RefreshToken"("userId");

-- CreateIndex
CREATE INDEX "RefreshToken_familyId_idx" ON "RefreshToken"("familyId");

-- CreateIndex
CREATE INDEX "RefreshToken_expiresAt_idx" ON "RefreshToken"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "Project_id_headSnapshotId_key" ON "Project"("id", "headSnapshotId");

-- CreateIndex
CREATE INDEX "ProjectMember_userId_idx" ON "ProjectMember"("userId");

-- CreateIndex
CREATE INDEX "ProjectSnapshot_projectId_parentId_idx" ON "ProjectSnapshot"("projectId", "parentId");

-- CreateIndex
CREATE INDEX "ProjectSnapshot_projectId_restoredFromId_idx" ON "ProjectSnapshot"("projectId", "restoredFromId");

-- CreateIndex
CREATE INDEX "ProjectSnapshot_authorId_idx" ON "ProjectSnapshot"("authorId");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectSnapshot_projectId_version_key" ON "ProjectSnapshot"("projectId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectSnapshot_projectId_id_key" ON "ProjectSnapshot"("projectId", "id");

-- CreateIndex
CREATE INDEX "SnapshotFile_sha256_idx" ON "SnapshotFile"("sha256");

-- CreateIndex
CREATE INDEX "ChatMessage_projectId_snapshotId_idx" ON "ChatMessage"("projectId", "snapshotId");

-- CreateIndex
CREATE INDEX "ChatMessage_authorId_idx" ON "ChatMessage"("authorId");

-- CreateIndex
CREATE UNIQUE INDEX "ChatMessage_projectId_seq_key" ON "ChatMessage"("projectId", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "ChatMessage_turnId_role_key" ON "ChatMessage"("turnId", "role");

-- CreateIndex
CREATE UNIQUE INDEX "UsageLog_turnId_key" ON "UsageLog"("turnId");

-- CreateIndex
CREATE INDEX "UsageLog_userId_usageDate_idx" ON "UsageLog"("userId", "usageDate");

-- CreateIndex
CREATE INDEX "UsageLog_projectId_idx" ON "UsageLog"("projectId");

-- CreateIndex
CREATE INDEX "UsageLog_unsettled_expiresAt_idx" ON "UsageLog"("expiresAt") WHERE ("settledAt" IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "Subscription_userId_key" ON "Subscription"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "Subscription_stripeCustomerId_key" ON "Subscription"("stripeCustomerId");

-- CreateIndex
CREATE UNIQUE INDEX "Subscription_stripeSubscriptionId_key" ON "Subscription"("stripeSubscriptionId");

-- CreateIndex
CREATE UNIQUE INDEX "SandboxSession_slug_key" ON "SandboxSession"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "SandboxSession_jobId_key" ON "SandboxSession"("jobId");

-- CreateIndex
CREATE INDEX "SandboxSession_live_userId_idx" ON "SandboxSession"("userId") WHERE ("endedAt" IS NULL);

-- CreateIndex
CREATE INDEX "SandboxSession_live_expiresAt_idx" ON "SandboxSession"("expiresAt") WHERE ("endedAt" IS NULL);

-- CreateIndex
CREATE INDEX "SandboxSession_projectId_snapshotId_idx" ON "SandboxSession"("projectId", "snapshotId");

-- CreateIndex
CREATE UNIQUE INDEX "SandboxSession_one_live_per_project_key" ON "SandboxSession"("projectId") WHERE ("endedAt" IS NULL);

-- AddForeignKey
ALTER TABLE "RefreshToken" ADD CONSTRAINT "RefreshToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefreshToken" ADD CONSTRAINT "RefreshToken_replacedById_fkey" FOREIGN KEY ("replacedById") REFERENCES "RefreshToken"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Project" ADD CONSTRAINT "Project_id_headSnapshotId_fkey" FOREIGN KEY ("id", "headSnapshotId") REFERENCES "ProjectSnapshot"("projectId", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ProjectMember" ADD CONSTRAINT "ProjectMember_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectMember" ADD CONSTRAINT "ProjectMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectSnapshot" ADD CONSTRAINT "ProjectSnapshot_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectSnapshot" ADD CONSTRAINT "ProjectSnapshot_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectSnapshot" ADD CONSTRAINT "ProjectSnapshot_projectId_parentId_fkey" FOREIGN KEY ("projectId", "parentId") REFERENCES "ProjectSnapshot"("projectId", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ProjectSnapshot" ADD CONSTRAINT "ProjectSnapshot_projectId_restoredFromId_fkey" FOREIGN KEY ("projectId", "restoredFromId") REFERENCES "ProjectSnapshot"("projectId", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "SnapshotFile" ADD CONSTRAINT "SnapshotFile_snapshotId_fkey" FOREIGN KEY ("snapshotId") REFERENCES "ProjectSnapshot"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChatMessage" ADD CONSTRAINT "ChatMessage_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChatMessage" ADD CONSTRAINT "ChatMessage_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChatMessage" ADD CONSTRAINT "ChatMessage_projectId_snapshotId_fkey" FOREIGN KEY ("projectId", "snapshotId") REFERENCES "ProjectSnapshot"("projectId", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "UsageLog" ADD CONSTRAINT "UsageLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UsageLog" ADD CONSTRAINT "UsageLog_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SandboxSession" ADD CONSTRAINT "SandboxSession_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SandboxSession" ADD CONSTRAINT "SandboxSession_projectId_snapshotId_fkey" FOREIGN KEY ("projectId", "snapshotId") REFERENCES "ProjectSnapshot"("projectId", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "SandboxSession" ADD CONSTRAINT "SandboxSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "User"
  ADD CONSTRAINT "User_email_check" CHECK ("email" = lower("email") AND "email" LIKE '_%@_%'),
  ADD CONSTRAINT "User_name_check" CHECK (char_length("name") BETWEEN 1 AND 50);

ALTER TABLE "RefreshToken"
  ADD CONSTRAINT "RefreshToken_tokenHash_check" CHECK ("tokenHash" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "RefreshToken_expiresAt_check" CHECK ("expiresAt" > "createdAt"),
  ADD CONSTRAINT "RefreshToken_replacedById_check" CHECK ("replacedById" <> "id");

ALTER TABLE "Project"
  ADD CONSTRAINT "Project_name_check" CHECK (char_length("name") BETWEEN 1 AND 100);

ALTER TABLE "ProjectSnapshot"
  ADD CONSTRAINT "ProjectSnapshot_version_check" CHECK ("version" >= 1),
  ADD CONSTRAINT "ProjectSnapshot_parent_check" CHECK (("version" = 1) = ("parentId" IS NULL)),
  ADD CONSTRAINT "ProjectSnapshot_restore_check" CHECK (("source" = 'RESTORE') = ("restoredFromId" IS NOT NULL));

ALTER TABLE "SnapshotFile"
  ADD CONSTRAINT "SnapshotFile_sha256_check" CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "SnapshotFile_sizeBytes_check" CHECK ("sizeBytes" >= 0),
  ADD CONSTRAINT "SnapshotFile_path_check" CHECK (
    "path" <> ''
    AND "path" !~ '(^|/)\.{0,2}(/|$)'
    AND "path" !~ '[[:cntrl:]]'
    AND position('\' in "path") = 0
  );

ALTER TABLE "ChatMessage"
  ADD CONSTRAINT "ChatMessage_seq_check" CHECK ("seq" >= 1),
  ADD CONSTRAINT "ChatMessage_content_check" CHECK ("role" <> 'USER' OR char_length("content") BETWEEN 1 AND 8000),
  ADD CONSTRAINT "ChatMessage_user_fields_check" CHECK ("role" <> 'USER' OR ("snapshotId" IS NULL AND "toolCalls" IS NULL)),
  ADD CONSTRAINT "ChatMessage_snapshot_check" CHECK ("snapshotId" IS NULL OR "status" = 'COMPLETED');

ALTER TABLE "UsageLog"
  ADD CONSTRAINT "UsageLog_reserved_check" CHECK ("reservedTokens" > 0),
  ADD CONSTRAINT "UsageLog_tokens_check" CHECK ("promptTokens" >= 0 AND "completionTokens" >= 0 AND "thinkingTokens" >= 0),
  ADD CONSTRAINT "UsageLog_charged_check" CHECK ("chargedTokens" = "promptTokens" + "completionTokens" + "thinkingTokens"),
  ADD CONSTRAINT "UsageLog_settled_check" CHECK (("settledAt" IS NULL) = ("outcome" IS NULL));

ALTER TABLE "SandboxSession"
  ADD CONSTRAINT "SandboxSession_slug_check" CHECK ("slug" ~ '^[a-z0-9]{24}$'),
  ADD CONSTRAINT "SandboxSession_ended_check" CHECK (("endedAt" IS NOT NULL) = ("status" IN ('FAILED', 'STOPPED', 'EXPIRED')));
