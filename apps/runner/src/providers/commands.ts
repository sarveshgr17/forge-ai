import { Writable } from "node:stream";
import { filePathSchema, MAX_SITE_BYTES, MAX_SITE_FILES } from "@forge/shared";
import { extract, pack } from "tar-stream";
import { type FileChanges, SandboxError, type SandboxProvider, type SiteFile } from "./types.ts";

/** Where the dev server listens in every sandbox. */
export const PORT = 5173;

const SYNC_TIMEOUT_MS = 60_000;
const INSTALL_TIMEOUT_MS = 4 * 60_000;
const INSTALL_ATTEMPTS = 3;
/** The connection to the registry failed. npm itself does not retry a download that breaks off. */
const NETWORK_ERROR = /^npm error code (ECONNRESET|ECONNREFUSED|ETIMEDOUT|ESOCKETTIMEDOUT|ERR_SOCKET_TIMEOUT|EIDLETIMEOUT|EAI_AGAIN|ENOTFOUND)$/m;
/** An installer, such as esbuild's, ran a file that was still open for writing. It works the next time. */
const BUSY_ERROR = /\bETXTBSY\b/;
const BUILD_TIMEOUT_MS = 90_000;
const READY_TIMEOUT_MS = 60_000;

/** How much of a command's output is kept for the logs. */
const OUTPUT_LIMIT = 4000;

/** An app that brings no packages of its own starts from the ones in the image (D99). */
const SEED = "[ -e node_modules ] || [ ! -d /opt/starter/node_modules ] || cp -a /opt/starter/node_modules .";

const START = `echo $$ > /tmp/dev.pid
rm -f /tmp/dev.exited
npm run dev -- --host 0.0.0.0 --port ${String(PORT)} --strictPort > /tmp/dev.log 2>&1
touch /tmp/dev.exited`;

/** Ends the dev server with everything that it started, and waits until it is gone. */
const STOP = `pid=$(cat /tmp/dev.pid 2>/dev/null) || exit 0
kill -TERM "-$pid" 2>/dev/null
for i in $(seq 50); do
  kill -0 "-$pid" 2>/dev/null || { rm -f /tmp/dev.pid; exit 0; }
  [ "$i" = 30 ] && kill -KILL "-$pid" 2>/dev/null
  sleep 0.1
done
exit 1`;

/** Runs inside the sandbox, because the runner cannot connect to it. */
const WAIT_UNTIL_READY = `
const { existsSync } = require("node:fs");
const check = () => fetch("http://127.0.0.1:${String(PORT)}/", { signal: AbortSignal.timeout(10_000) })
  .then((response) => response.status < 500, () => false);
(async () => {
  while (!(await check())) {
    if (existsSync("/tmp/dev.exited")) process.exit(1);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  process.exit(0);
})();`;

export interface RunOptions {
  timeoutMs: number;
  /** The command must not wait for the end of its input, which may never come. */
  stdin?: Buffer;
  env?: Record<string, string>;
  /** Gets the output itself. What the command prints as errors is still returned. */
  stdout?: Writable;
}

/** How a provider runs commands in its sandboxes. */
export interface Shell {
  /** Returns the end of the output. Rejects if the command does not finish in time. */
  run: (
    sessionId: string,
    command: string[],
    options: RunOptions,
  ) => Promise<{ exitCode: number | null; output: string }>;
  /** Starts a command that goes on after this resolves. */
  runDetached: (sessionId: string, command: string[], env: Record<string, string>) => Promise<void>;
}

/** Keeps the end of what is written to it. */
export function createTail(): { open: () => Writable; read: () => string } {
  let output = "";
  return {
    open: () =>
      new Writable({
        write(chunk: Buffer, _encoding, done) {
          output = (output + chunk.toString()).slice(-OUTPUT_LIMIT);
          done();
        },
      }),
    read: () => output,
  };
}

/** Paths are data here: tar and `rm --` take any name that a project may have. */
async function createArchive({ files }: FileChanges): Promise<Buffer> {
  const archive = pack();
  for (const { path, content } of files) archive.entry({ name: path, mode: 0o644 }, content);
  archive.finalize();
  const chunks: Buffer[] = [];
  for await (const chunk of archive) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

/** Keeps all of what is written to it, up to a limit. */
function createBuffer(limit: number): { sink: Writable; read: () => Buffer } {
  const chunks: Buffer[] = [];
  let size = 0;
  const sink = new Writable({
    write(chunk: Buffer, _encoding, done) {
      size += chunk.length;
      if (size <= limit) chunks.push(chunk);
      done();
    },
  });
  return {
    sink,
    read: () => {
      if (size > limit) throw tooLarge();
      return Buffer.concat(chunks);
    },
  };
}

const tooLarge = () => {
  const message = `The built app has more than ${String(MAX_SITE_FILES)} files or ${String(MAX_SITE_BYTES / 1024 / 1024)} MB.`;
  return new SandboxError("PROJECT_TOO_LARGE", message, { output: message });
};

/** Only ordinary files with ordinary names: the app decides what is in the archive. */
export async function readArchive(archive: Buffer): Promise<SiteFile[]> {
  const files: SiteFile[] = [];
  let size = 0;
  const reader = extract();
  reader.end(archive);
  for await (const entry of reader) {
    const { type, name } = entry.header;
    const chunks: Buffer[] = [];
    for await (const chunk of entry) chunks.push(chunk as Buffer);
    const path = filePathSchema.safeParse(name.replace(/^\.\//, ""));
    if (type !== "file" || !path.success) continue;
    const content = Buffer.concat(chunks);
    size += content.length;
    files.push({ path: path.data, content });
    if (files.length > MAX_SITE_FILES || size > MAX_SITE_BYTES) throw tooLarge();
  }
  return files;
}

/** The steps that are the same in every kind of sandbox. */
export function createCommands(
  { run, runDetached }: Shell,
  {
    hostOf,
    installEnv = {},
  }: {
    /** The host name that the preview proxy uses for a sandbox. */
    hostOf: (sessionId: string) => string;
    installEnv?: Record<string, string>;
  },
): Pick<SandboxProvider, "sync" | "install" | "build" | "readSite" | "start" | "stop" | "waitUntilReady"> {
  /**
   * Gives `input` to a command. `head` ends it: closing the input instead would depend on every
   * proxy on the way passing on a half-closed connection.
   */
  async function feed(sessionId: string, command: string, input: Buffer): Promise<void> {
    const script = ["sh", "-c", `head -c "$1" | ${command}`, "sh", String(input.length)];
    const options = { timeoutMs: SYNC_TIMEOUT_MS, stdin: input };
    const { exitCode, output } = await run(sessionId, script, options);
    if (exitCode !== 0) throw new Error(`Could not write files: ${output}`);
  }

  return {
    async sync(sessionId, changes) {
      if (changes.deleted.length > 0) {
        // Not as arguments, whose total length is limited.
        await feed(sessionId, "xargs -0 rm -rf --", Buffer.from(changes.deleted.join("\0")));
      }
      if (changes.files.length > 0) {
        // --recursive-unlink lets a file replace what is left of a folder with its name.
        const unpack = "tar -x --no-same-owner --recursive-unlink";
        await feed(sessionId, unpack, await createArchive(changes));
      }
    },

    async install(sessionId) {
      const seed = await run(sessionId, ["sh", "-c", SEED], { timeoutMs: SYNC_TIMEOUT_MS });
      if (seed.exitCode !== 0) throw new Error(`Could not copy the packages: ${seed.output}`);
      const env = { ...installEnv, npm_config_cache: "/tmp/npm-cache" };
      // `install` rather than `ci`: an edited package.json need not match the lockfile.
      const command = ["npm", "install", "--no-audit", "--no-fund", "--loglevel=error"];
      const endsAt = Date.now() + INSTALL_TIMEOUT_MS;
      for (let attempt = 1; ; attempt++) {
        // The cache stays between attempts, so each goes on from what the last one downloaded.
        const options = { timeoutMs: Math.max(1, endsAt - Date.now()), env };
        const { exitCode, output } = await run(sessionId, command, options).catch((cause: unknown) => {
          throw new SandboxError("NETWORK_FAILED", "npm install did not finish", { cause });
        });
        if (exitCode === 0) break;
        const isNetwork = NETWORK_ERROR.test(output);
        const isPassing = isNetwork || BUSY_ERROR.test(output);
        if (isPassing && attempt < INSTALL_ATTEMPTS) continue;
        const code = isNetwork ? "NETWORK_FAILED" : "INSTALL_FAILED";
        // Without the output if the app is not to blame.
        throw new SandboxError(code, `npm install failed: ${output}`, isPassing ? {} : { output });
      }
      await run(sessionId, ["rm", "-rf", "/tmp/npm-cache"], { timeoutMs: 10_000 }); // it takes up memory
    },

    async build(sessionId) {
      const options = { timeoutMs: BUILD_TIMEOUT_MS, env: { NO_COLOR: "1" } };
      const { exitCode, output } = await run(sessionId, ["npm", "run", "build"], options);
      if (exitCode === 0) return undefined;
      // 128 and more: ended by a signal, usually because the sandbox ran out of memory.
      if (exitCode === null || exitCode >= 128) throw new Error(`The build was killed: ${output}`);
      return output;
    },

    async readSite(sessionId) {
      // Room for the headers that tar adds to each file.
      const buffer = createBuffer(MAX_SITE_BYTES + MAX_SITE_FILES * 2048);
      const command = ["sh", "-c", "[ ! -d dist ] || tar -c -C dist ."];
      const { exitCode, output } = await run(sessionId, command, { timeoutMs: SYNC_TIMEOUT_MS, stdout: buffer.sink });
      if (exitCode !== 0) throw new Error(`Could not read the built app: ${output}`);
      const archive = buffer.read();
      return archive.length === 0 ? [] : readArchive(archive);
    },

    async start(sessionId) {
      // Vite refuses host names that it does not know. The preview proxy uses this one.
      const env = { __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS: hostOf(sessionId) };
      // A process group of its own, so that `stop` finds all of it.
      await runDetached(sessionId, ["setsid", "sh", "-c", START], env);
    },

    async stop(sessionId) {
      const { exitCode, output } = await run(sessionId, ["sh", "-c", STOP], { timeoutMs: 15_000 });
      if (exitCode !== 0) throw new Error(`Could not stop the app: ${output}`);
    },

    async waitUntilReady(sessionId) {
      const options = { timeoutMs: READY_TIMEOUT_MS };
      const failure = await run(sessionId, ["node", "-e", WAIT_UNTIL_READY], options).then(
        ({ exitCode }) => (exitCode === 0 ? undefined : { cause: "The dev server exited" }),
        (cause: unknown) => ({ cause }),
      );
      if (!failure) return;
      const tail = ["tail", "-c", "2000", "/tmp/dev.log"];
      const { output } = await run(sessionId, tail, { timeoutMs: 5000 }).catch(() => ({ output: "" }));
      throw new SandboxError("START_FAILED", `The app did not start: ${output}`, { ...failure, output });
    },
  };
}
