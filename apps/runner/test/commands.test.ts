import { expect, it } from "vitest";
import { createCommands } from "../src/providers/commands.ts";
import { SandboxError } from "../src/providers/types.ts";

const DROPPED = { exitCode: 1, output: "npm error code ECONNRESET\nnpm error network aborted\n" };
const REFUSED = { exitCode: 1, output: "npm error code E404\nnpm error 404 no-such-package\n" };
const DONE = { exitCode: 0, output: "" };

/** Each `npm install` gives the next result. The last one repeats. */
function start(...results: (typeof DONE | Error)[]) {
  let installs = 0;
  const next = () => {
    const result = results[Math.min(installs++, results.length - 1)] ?? DONE;
    return result instanceof Error ? Promise.reject(result) : Promise.resolve(result);
  };
  const { install } = createCommands(
    {
      run: (_sessionId, command) =>
        command.join(" ").includes("npm install") ? next() : Promise.resolve(DONE),
      runDetached: () => Promise.resolve(),
    },
    { hostOf: (sessionId) => sessionId },
  );
  const failure = () => install("x").then(() => undefined, (error: unknown) => error as SandboxError);
  return { failure, installs: () => installs };
}

it("installs again when the connection to npm was dropped", async () => {
  const { failure, installs } = start(DROPPED, DROPPED, DONE);
  expect(await failure()).toBeUndefined();
  expect(installs()).toBe(3);
});

it("installs again when a dependency's installer ran a program that was still being written", async () => {
  const busy = { exitCode: 1, output: "npm error code 1\nnpm error Error: spawnSync /x/esbuild ETXTBSY\n" };
  const { failure, installs } = start(busy, DONE);
  expect(await failure()).toBeUndefined();
  expect(installs()).toBe(2);
});

it("gives up after three drops, and does not blame the app", async () => {
  const { failure, installs } = start(DROPPED);
  const error = await failure();
  expect(error).toBeInstanceOf(SandboxError);
  expect(error).toMatchObject({ code: "NETWORK_FAILED", output: undefined });
  expect(error?.message).toContain("ECONNRESET");
  expect(installs()).toBe(3);
});

it("says that the connection may be the reason when npm install takes too long", async () => {
  const { failure } = start(new Error("Command did not finish"));
  expect(await failure()).toMatchObject({ code: "NETWORK_FAILED", output: undefined });
});

it("does not try again when npm refuses what the app asks for", async () => {
  const { failure, installs } = start(REFUSED);
  expect(await failure()).toMatchObject({ code: "INSTALL_FAILED", output: REFUSED.output });
  expect(installs()).toBe(1);
});
