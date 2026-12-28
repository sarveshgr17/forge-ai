import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import type { SandboxProvider, SandboxSpec } from "../src/providers/types.ts";

/** What the contract needs besides the provider itself, to look at a sandbox from outside. */
export interface Harness {
  provider: SandboxProvider;
  /** Runs a command inside a sandbox, as its user. */
  exec: (sessionId: string, command: string[]) => Promise<{ exitCode: number; output: string }>;
  /** Fetches a URL from where the preview proxy will be. */
  get: (sessionId: string, url: string) => Promise<{ status: number; body: string }>;
  /** Names of everything that still exists for a sandbox. */
  leftovers: (sessionId: string) => Promise<string[]>;
}

export const newSpec = (): SandboxSpec => ({
  sessionId: randomUUID(),
  slug: randomUUID().replaceAll("-", "").slice(0, 24),
});

export const text = (path: string, content: string) => ({ path, content: Buffer.from(content) });

/** A dev server without dependencies. It takes the same arguments as Vite. */
export const APP = [
  text("package.json", JSON.stringify({ name: "app", scripts: { dev: "node server.mjs" } })),
  text(
    "server.mjs",
    `import { createServer } from "node:http";
     import { readFileSync } from "node:fs";
     import { parseArgs } from "node:util";
     const { values } = parseArgs({ options: {
       host: { type: "string" }, port: { type: "string" }, strictPort: { type: "boolean" } } });
     createServer((_, res) => res.end(readFileSync("message.txt")))
       .listen(Number(values.port), values.host);`,
  ),
  text("message.txt", "hello"),
];

/** Every SandboxProvider must pass this. */
export function describeProviderContract(name: string, createHarness: () => Harness): void {
  describe(`${name} fulfils the SandboxProvider contract`, () => {
    const harness = createHarness();
    const { provider, exec, get, leftovers } = harness;

    describe("a sandbox from start to end", () => {
      const spec = newSpec();
      const { sessionId } = spec;
      const read = async (path: string) => (await exec(sessionId, ["cat", path])).output;
      let target: string;

      beforeAll(async () => {
        const sandbox = await provider.create(spec);
        expect(sandbox.ref).not.toBe("");
        target = sandbox.target;
        await provider.sync(sessionId, { files: APP, deleted: [] });
        await provider.install(sessionId);
        await provider.start(sessionId);
        await provider.waitUntilReady(sessionId);
      });
      afterAll(() => provider.destroy(sessionId));

      it("serves the app at its target", async () => {
        expect(await get(sessionId, target)).toEqual({ status: 200, body: "hello" });
      });

      it("is listed with its slug", async () => {
        expect(await provider.list()).toContainEqual(spec);
      });

      it("takes changes while it runs", async () => {
        await provider.sync(sessionId, { files: [text("message.txt", "changed")], deleted: [] });
        expect(await get(sessionId, target)).toEqual({ status: 200, body: "changed" });
      });

      it("restarts the app, and leaves its files alone", async () => {
        await provider.stop(sessionId);
        await expect(get(sessionId, target)).rejects.toThrow();
        await provider.stop(sessionId); // nothing to stop
        await provider.start(sessionId);
        await provider.waitUntilReady(sessionId);
        expect(await get(sessionId, target)).toEqual({ status: 200, body: "changed" });
      });

      it("writes any path that a project may have, byte for byte", async () => {
        const long = `${"folder/".repeat(40)}file.ts`;
        const files = [
          text("src/[id]/page (1).tsx", "a"),
          text("-rf", "b"),
          text(" $(id) 'q\"", "c"),
          text("héllo/👋.txt", "d"),
          text(long, "e"),
          text("empty", ""),
          text("large.txt", "x".repeat(1_000_000)),
        ];
        await provider.sync(sessionId, { files, deleted: [] });
        for (const { path, content } of files) {
          expect(await read(`./${path}`), path).toBe(content.toString());
        }
        await provider.sync(sessionId, { files: [], deleted: files.map(({ path }) => path) });
        for (const { path } of files) {
          expect((await exec(sessionId, ["test", "-e", `./${path}`])).exitCode, path).toBe(1);
        }
        expect(await read("message.txt")).toBe("changed");
      });

      it("can turn a folder into a file and back", async () => {
        await provider.sync(sessionId, { files: [text("x/y/z", "deep")], deleted: [] });
        await provider.sync(sessionId, { files: [text("x", "file")], deleted: ["x/y/z"] });
        expect(await read("x")).toBe("file");
        await provider.sync(sessionId, { files: [text("x/y/z", "deep")], deleted: ["x"] });
        expect(await read("x/y/z")).toBe("deep");
        // Other files in a folder stay.
        await provider.sync(sessionId, { files: [text("x/y/new", "")], deleted: [] });
        expect(await read("x/y/z")).toBe("deep");
      });

      it("does nothing when there is nothing to change", async () => {
        await provider.sync(sessionId, { files: [], deleted: [] });
        expect(await read("message.txt")).toBe("changed");
      });
    });

    const createWith = async (scripts: Record<string, string>, rest: object = {}) => {
      const spec = newSpec();
      onTestFinished(() => provider.destroy(spec.sessionId));
      await provider.create(spec);
      const manifest = text("package.json", JSON.stringify({ name: "app", scripts, ...rest }));
      await provider.sync(spec.sessionId, { files: [manifest], deleted: [] });
      return spec.sessionId;
    };

    it("installs dependencies from the npm registry", async () => {
      const sessionId = await createWith({}, { dependencies: { "is-number": "7.0.0" } });
      await provider.install(sessionId);
      const { exitCode } = await exec(sessionId, ["test", "-f", "node_modules/is-number/index.js"]);
      expect(exitCode).toBe(0);
    });

    it("starts from the starter app's packages, also without a connection to npm", async () => {
      const starter = join(import.meta.dirname, "../../api/templates/starter");
      const spec = newSpec();
      onTestFinished(() => provider.destroy(spec.sessionId));
      await provider.create(spec);
      const files = await Promise.all(
        ["package.json", "package-lock.json"].map(async (path) => ({ path, content: await readFile(join(starter, path)) })),
      );
      files.push(text(".npmrc", "registry=https://registry.invalid/\nfetch-retries=0\n"));
      await provider.sync(spec.sessionId, { files, deleted: [] });
      await provider.install(spec.sessionId);
      const { exitCode } = await exec(spec.sessionId, ["node_modules/.bin/vite", "--version"]);
      expect(exitCode).toBe(0);
    });

    it("runs the programs that dependencies such as esbuild bring", async () => {
      const sessionId = await createWith({ postinstall: "cp /bin/true ./program && ./program" });
      await provider.install(sessionId);
    });

    it("rejects with INSTALL_FAILED when npm install fails", async () => {
      const sessionId = await createWith({ postinstall: "echo the-reason; exit 1" });
      await expect(provider.install(sessionId)).rejects.toMatchObject({
        code: "INSTALL_FAILED",
        message: expect.stringContaining("the-reason") as string,
      });
    });

    it("says what npm install printed if it refuses, for the check", async () => {
      const sessionId = await createWith({ postinstall: "echo the-reason; exit 1" });
      const error: unknown = await provider.install(sessionId).catch((cause: unknown) => cause);
      expect(error).toMatchObject({ output: expect.stringContaining("the-reason") as string });
    });

    it("builds an app, or returns what the failed build printed", async () => {
      const good = await createWith({ build: "echo fine" });
      expect(await provider.build(good)).toBeUndefined();
      const bad = await createWith({ build: "echo the-reason; exit 2" });
      expect(await provider.build(bad)).toContain("the-reason");
    });

    it("reads what the build made, byte for byte, and nothing if it made nothing", async () => {
      const script = "mkdir -p dist/assets && printf '\\000\\377' > dist/assets/a.bin && echo page > dist/index.html && ln -s /etc/passwd dist/link";
      const sessionId = await createWith({ build: script });
      expect(await provider.readSite(sessionId)).toEqual([]);
      expect(await provider.build(sessionId)).toBeUndefined();
      const files = (await provider.readSite(sessionId)).toSorted((a, b) => a.path.localeCompare(b.path));
      expect(files.map(({ path }) => path)).toEqual(["assets/a.bin", "index.html"]);
      expect(files[0]?.content).toEqual(Buffer.from([0, 255]));
    });

    it("rejects if the build was killed, which says nothing about the app", async () => {
      const sessionId = await createWith({ build: "kill -9 $$" });
      await expect(provider.build(sessionId)).rejects.toThrow("killed");
    });

    it("rejects with START_FAILED when the app exits instead of serving", async () => {
      const sessionId = await createWith({ dev: "echo the-reason; exit 1" });
      await provider.start(sessionId);
      await expect(provider.waitUntilReady(sessionId)).rejects.toMatchObject({
        code: "START_FAILED",
        message: expect.stringContaining("the-reason") as string,
        output: expect.stringContaining("the-reason") as string,
      });
    });

    it("destroys everything, and can do so twice, at once, or for an unknown sandbox", async () => {
      const spec = newSpec();
      const { sessionId } = spec;
      await provider.create(spec);
      expect(await leftovers(sessionId)).not.toEqual([]);
      await Promise.all([provider.destroy(sessionId), provider.destroy(sessionId)]);
      await provider.destroy(sessionId);
      await provider.destroy(randomUUID());
      expect(await leftovers(sessionId)).toEqual([]);
      expect(await provider.list()).not.toContainEqual(spec);
    });
  });
}
