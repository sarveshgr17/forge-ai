import { MAX_SITE_FILES } from "@forge/shared";
import { pack } from "tar-stream";
import { expect, it } from "vitest";
import { readArchive } from "../src/providers/commands.ts";
import { SandboxError } from "../src/providers/types.ts";
import { createPublisher } from "../src/publish.ts";
import { createWorld } from "./fakes.ts";

function start() {
  const world = createWorld();
  const { sessionId: publicationId, slug } = world.fakeApi.addPublication();
  return { ...world, job: { publicationId, slug }, publish: createPublisher(world.deps) };
}

it("builds the app in a sandbox of its own, sends what came out, and removes the sandbox", async () => {
  const { publish, job, fakeApi, fakeProvider } = start();
  await publish(job);
  expect(fakeProvider.calls).toEqual(["destroy", "create", "sync", "install", "build", "readSite", "destroy"]);
  expect(fakeApi.published.map(({ path }) => path)).toEqual(["index.html"]);
  expect(fakeApi.publishResults).toEqual([{ status: "built" }]);
  expect(fakeProvider.existing.size).toBe(0);
});

it("sends no files when the build fails, only what it printed", async () => {
  const { publish, job, fakeApi, fakeProvider } = start();
  fakeProvider.buildOutput = "error TS2304";
  await publish(job);
  expect(fakeApi.published).toEqual([]);
  expect(fakeApi.publishResults).toEqual([{ status: "failed", output: "error TS2304" }]);
});

it("says so if the built app is too large", async () => {
  const { publish, job, fakeApi, fakeProvider } = start();
  fakeProvider.failAt("readSite", new SandboxError("PROJECT_TOO_LARGE", "x", { output: "too large" }));
  await publish(job);
  expect(fakeApi.publishResults).toEqual([{ status: "failed", output: "too large" }]);
});

it.each(["create", "sync", "install", "build", "readSite"])(
  "does not blame the app when %s breaks, and leaves nothing behind",
  async (step) => {
    const { publish, job, fakeApi, fakeProvider } = start();
    fakeProvider.failAt(step);
    await expect(publish(job)).rejects.toThrow(`${step} failed`);
    expect(fakeApi.publishResults).toEqual([{ status: "skipped" }]);
    expect(fakeProvider.existing.size).toBe(0);
  },
);

it("does nothing if the publication is over", async () => {
  const { publish, job, fakeProvider } = start();
  await publish({ ...job, publicationId: crypto.randomUUID() });
  expect(fakeProvider.calls).toEqual([]);
});

async function archive(entries: { name: string; type?: "symlink" | "file"; linkname?: string; content?: string }[]) {
  const tar = pack();
  for (const { content = "x", ...header } of entries) {
    if (header.type === "symlink") tar.entry(header);
    else tar.entry(header, content);
  }
  tar.finalize();
  const chunks: Buffer[] = [];
  for await (const chunk of tar) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

it("takes only ordinary files with safe names from what an app has built", async () => {
  const files = await readArchive(
    await archive([
      { name: "./index.html", content: "page" },
      { name: "./assets/a-12345678.js" },
      { name: "../escape" },
      { name: "/etc/passwd" },
      { name: "./a/../../b" },
      { name: "./secrets", type: "symlink", linkname: "/etc/passwd" },
    ]),
  );
  expect(files.map(({ path }) => path)).toEqual(["index.html", "assets/a-12345678.js"]);
  expect(files[0]?.content.toString()).toBe("page");
});

it("refuses more files than an app may publish", async () => {
  const names = Array.from({ length: MAX_SITE_FILES + 1 }, (_, index) => ({ name: `./${String(index)}` }));
  await expect(readArchive(await archive(names))).rejects.toMatchObject({ code: "PROJECT_TOO_LARGE" });
});
