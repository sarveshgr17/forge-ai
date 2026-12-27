import { createHash, randomUUID } from "node:crypto";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it, onTestFinished } from "vitest";
import { createInternalApi } from "../src/api.ts";

const sha256 = (content: string) => createHash("sha256").update(content).digest("hex");
const snapshotId = randomUUID();
const token = "t".repeat(32);

async function serve(listener: RequestListener) {
  const server = createServer(listener);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => { server.close(); });
  const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  return { url, api: createInternalApi({ url, token, retryDelayMs: 1 }) };
}

/** An API with one file, whose storage returns `stored`. */
async function serveFile(stored: string, file: { sha256: string; sizeBytes: number }) {
  const seen: (string | undefined)[] = [];
  const { api, url } = await serve((request, response) => {
    seen.push(request.headers.authorization);
    if (request.url === "/blob") return response.end(stored);
    const files = [{ path: "a.txt", ...file, url: `${url}/blob` }];
    return response.end(JSON.stringify({ snapshotId, files, deleted: [] }));
  });
  return { api, seen };
}

it("downloads the files, and shows its token to the API but not to storage", async () => {
  const { api, seen } = await serveFile("hi", { sha256: sha256("hi"), sizeBytes: 2 });
  expect(await api.files(randomUUID())).toEqual({
    snapshotId,
    changes: { files: [{ path: "a.txt", content: Buffer.from("hi") }], deleted: [] },
  });
  expect(seen).toEqual([`Bearer ${token}`, undefined]);
});

it("refuses a file that does not match its hash", async () => {
  const { api } = await serveFile("tampered", { sha256: sha256("hi"), sizeBytes: 8 });
  await expect(api.files(randomUUID())).rejects.toThrow(/hash/);
});

it("refuses a project that is too large before downloading it", async () => {
  const { api, seen } = await serveFile("hi", { sha256: sha256("hi"), sizeBytes: 100_000_000 });
  await expect(api.files(randomUUID())).rejects.toMatchObject({ code: "PROJECT_TOO_LARGE" });
  expect(seen).toHaveLength(1);
});

it("tries again when the API is briefly down, but not when it refuses", async () => {
  let requests = 0;
  const { api } = await serve((_request, response) => {
    requests += 1;
    response.statusCode = requests < 3 ? 503 : 200;
    response.end(JSON.stringify({ accepted: true, status: "SYNCING" }));
  });
  const id = randomUUID();
  expect(await api.report(id, { status: "SYNCING" })).toEqual({ accepted: true, status: "SYNCING" });
  expect(requests).toBe(3);

  let refusals = 0;
  const { api: strict } = await serve((_request, response) => {
    refusals += 1;
    response.statusCode = 401;
    response.end("{}");
  });
  await expect(strict.report(id, { status: "SYNCING" })).rejects.toThrow("401");
  expect(refusals).toBe(1);
});

it("a session that is over has no changes", async () => {
  const { api } = await serve((_request, response) => {
    response.statusCode = 404;
    response.end("{}");
  });
  expect(await api.changes(randomUUID())).toBeUndefined();
});

it("downloads the files of a check, and has none if it is over", async () => {
  const { api, url } = await serve((request, response) => {
    if (request.url === "/blob") return response.end("hi");
    if (request.url === `/internal/checks/${open}/files`) {
      const files = [{ path: "a.txt", sha256: sha256("hi"), sizeBytes: 2, url: `${url}/blob` }];
      return response.end(JSON.stringify({ files }));
    }
    response.statusCode = 404;
    return response.end("{}");
  });
  const open = randomUUID();
  expect(await api.checkFiles(open)).toEqual({ files: [{ path: "a.txt", content: Buffer.from("hi") }], deleted: [] });
  expect(await api.checkFiles(randomUUID())).toBeUndefined();
  await api.reportCheck(randomUUID(), { status: "passed" }); // nobody waits, which is no error
});
