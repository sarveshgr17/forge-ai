import { createHash } from "node:crypto";
import { HeadObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { afterAll, describe, expect, it } from "vitest";
import {
  createActor,
  createProject,
  headOf,
  startApp,
  uniqueContent,
} from "../helpers.ts";
import { testS3Client } from "../s3-client.ts";
import { testS3Env } from "../services.ts";

const s3 = testS3Client();
afterAll(() => { s3.destroy(); });

const sha256 = (content: string) => createHash("sha256").update(content).digest("hex");
const objectOf = (hash: string) => ({ Bucket: testS3Env.S3_BUCKET, Key: `blobs/${hash}` });
const statusOf = (url: string, init?: RequestInit) => fetch(url, init).then((r) => r.status);

describe("blobs", () => {
  it("are stored under the SHA-256 of their content", async () => {
    const { blobs } = await startApp();
    const content = `${uniqueContent()}héllo`;
    const stored = await blobs.put(content);
    expect(stored).toEqual({
      sha256: sha256(content),
      sizeBytes: Buffer.byteLength(content),
      created: true,
    });
    const { ContentLength } = await s3.send(new HeadObjectCommand(objectOf(stored.sha256)));
    expect(ContentLength).toBe(stored.sizeBytes);
    expect((await blobs.get(stored.sha256)).toString()).toBe(content);
  });

  it("are written once for identical content, even when stored at the same time", async () => {
    const { blobs } = await startApp();
    const content = uniqueContent();
    const stored = await Promise.all(Array.from({ length: 8 }, () => blobs.put(content)));
    expect(new Set(stored.map((blob) => blob.sha256)).size).toBe(1);
    expect(stored.filter((blob) => blob.created)).toHaveLength(1);
    expect(await blobs.put(content)).toMatchObject({ created: false });
  });

  it("are shared between paths and projects", async () => {
    const app = await startApp();
    const ada = await createActor(app);
    const [one, two] = [await createProject(ada), await createProject(ada)];
    const content = uniqueContent();
    const save = async (projectId: string, path: string, baseSnapshotId: string) => {
      const body = { path, content, baseSnapshotId };
      const response = await ada.send("PUT", `/api/projects/${projectId}/files`, body);
      return response.json<{ id: string }>().id;
    };
    const v2 = await save(one.id, "a.ts", one.headSnapshotId);
    const { LastModified } = await s3.send(new HeadObjectCommand(objectOf(sha256(content))));
    await save(one.id, "b.ts", v2);
    await save(two.id, "c.ts", two.headSnapshotId);

    const files = [...(await headOf(ada, one.id)).files, ...(await headOf(ada, two.id)).files];
    const same = files.filter((file) => file.sha256 === sha256(content));
    expect(same.map((file) => file.path).sort()).toEqual(["a.ts", "b.ts", "c.ts"]);
    const after = await s3.send(new HeadObjectCommand(objectOf(sha256(content))));
    expect(after.LastModified).toEqual(LastModified);
  });

  it("are checked against their hash when read", async () => {
    const { blobs } = await startApp();
    const { sha256: hash } = await blobs.put(uniqueContent());
    await s3.send(new PutObjectCommand({ ...objectOf(hash), Body: "tampered" }));
    await expect(blobs.get(hash)).rejects.toThrow(/does not match/);
  });

  it("can be read, but not written, through a short-lived presigned URL", async () => {
    const { blobs } = await startApp();
    const content = uniqueContent();
    const { sha256: hash } = await blobs.put(content);
    const url = await blobs.presignGet(hash, 60);
    const response = await fetch(url);
    expect(await response.text()).toBe(content);
    // Never rendered as a page from the storage origin.
    expect(response.headers.get("content-type")).toBe("application/octet-stream");

    // RustFS refuses a write early because of `x-id`, so drop that and test the signature.
    const forged = new URL(url);
    forged.searchParams.delete("x-id");
    expect(await statusOf(forged.href, { method: "PUT", body: "x" })).toBe(403);
    expect(await statusOf(forged.href, { method: "DELETE" })).toBe(403);
    expect(await statusOf(url.replace(hash, sha256("other")))).toBe(403);
    expect((await blobs.get(hash)).toString()).toBe(content);

    const brief = await blobs.presignGet(hash, 1);
    await expect.poll(() => statusOf(brief), { timeout: 5000, interval: 250 }).toBe(403);
  });
});
