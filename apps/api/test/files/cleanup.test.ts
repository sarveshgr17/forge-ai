import { randomUUID } from "node:crypto";
import { expect, it, onTestFinished } from "vitest";
import type { BlobStore } from "../../src/lib/s3.ts";
import { deleteExpiredTokens, deleteUnusedBlobs } from "../../src/modules/files/cleanup.ts";
import { createActor, createProject, headOf, post, signup, startApp, uniqueContent } from "../helpers.ts";

const HOUR = 3_600_000;
const later = (hours: number) => new Date(Date.now() + hours * HOUR);

/** Shows the cleanup only these blobs: the other tests share the bucket. */
const only = (blobs: BlobStore, hashes: string[]): BlobStore => ({
  ...blobs,
  async *listBefore() { yield await Promise.resolve(hashes); },
});

it("deletes content once nothing has used it for a day, and nothing else", async () => {
  const app = await startApp();
  const ada = await createActor(app);
  const project = await createProject(ada);
  const used = uniqueContent();
  const body = { path: "a.ts", content: used, baseSnapshotId: project.headSnapshotId };
  await ada.send("PUT", `/api/projects/${project.id}/files`, body);
  const usedHash = (await headOf(ada, project.id)).files.find(({ path }) => path === "a.ts")?.sha256 ?? "";
  const { sha256: unused } = await app.blobs.put(uniqueContent());
  const stores = { prisma: app.prisma, blobs: only(app.blobs, [usedHash, unused]) };
  onTestFinished(async () => { await app.prisma.unusedBlob.deleteMany({ where: { sha256: { in: [usedHash, unused] } } }); });

  await deleteUnusedBlobs(stores);
  expect(await app.prisma.unusedBlob.count({ where: { sha256: unused } })).toBe(1);
  expect(await app.prisma.unusedBlob.count({ where: { sha256: usedHash } })).toBe(0);
  await app.blobs.get(unused);
  await deleteUnusedBlobs(stores, later(23));
  await app.blobs.get(unused);

  await deleteUnusedBlobs(stores, later(25));
  await expect(app.blobs.get(unused)).rejects.toThrow();
  expect((await app.blobs.get(usedHash)).toString()).toBe(used);
});

it("keeps content that was stored again after it was marked", async () => {
  const app = await startApp();
  const content = uniqueContent();
  const { sha256 } = await app.blobs.put(content);
  const stores = { prisma: app.prisma, blobs: only(app.blobs, [sha256]) };
  await deleteUnusedBlobs(stores);
  await app.blobs.put(content);
  await deleteUnusedBlobs({ ...stores, blobs: only(app.blobs, []) }, later(25));
  expect((await app.blobs.get(sha256)).toString()).toBe(content);
});

it("finds blobs by their age", async () => {
  const app = await startApp();
  const { sha256 } = await app.blobs.put(uniqueContent());
  const list = async (time: Date) => {
    const found: string[] = [];
    for await (const page of app.blobs.listBefore(time)) found.push(...page);
    return found;
  };
  expect(await list(later(1))).toContain(sha256);
  expect(await list(later(-1))).not.toContain(sha256);
});

it("deletes expired sign-ins, and leaves the others", async () => {
  const app = await startApp();
  const { user, refreshToken } = await signup(app);
  const old = { userId: user.id, familyId: randomUUID(), createdAt: later(-48) };
  await app.prisma.refreshToken.create({
    data: { ...old, tokenHash: randomUUID().replaceAll("-", "").repeat(2), expiresAt: later(-1) },
  });
  await deleteExpiredTokens(app.prisma);
  expect(await app.prisma.refreshToken.count({ where: { userId: user.id } })).toBe(1);
  expect((await post(app, "/api/auth/refresh", { refreshToken })).statusCode).toBe(200);
});
