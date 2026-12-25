import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { connect } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createFakeGemini } from "../../../scripts/fake-gemini.ts";
import { buildApp } from "../src/app.ts";
import { chatUrl, openChat, parseEvents, settled, startWorkspace } from "./ai/helpers.ts";
import { never, reply, scriptedModel, text } from "./ai/model.ts";
import { PASSWORD, startApp, testConfig, testEnv, uniqueEmail } from "./helpers.ts";

/** Far below the 10 seconds after which Docker kills a container. */
const SOON_MS = 3000;

const hang = async function* () {
  yield* text("Hm");
  await never();
};
const timed = async (work: Promise<unknown>) => {
  const start = Date.now();
  await work;
  return Date.now() - start;
};

describe("closing the app", () => {
  // `fetch` replaces the connection of an aborted request by a new one, on which it sends
  // nothing. Node does not count that one as idle, and waited more than a minute for it.
  it("is quick after a finished turn that an aborted one followed", async () => {
    const workspace = await startWorkspace(scriptedModel(reply(), hang));
    await (await openChat(workspace)).ended;
    const aborted = await openChat(workspace);
    await aborted.until(({ event }) => event === "message");
    aborted.drop();
    await aborted.ended;
    await settled(workspace);
    expect(await timed(workspace.app.close())).toBeLessThan(SOON_MS);
  });

  it("does not wait for a connection that has never sent anything", async () => {
    const app = await startApp();
    await app.listen({ port: 0, host: "127.0.0.1" });
    const socket = connect((app.server.address() as AddressInfo).port, "127.0.0.1");
    onTestFinished(() => { socket.destroy(); });
    socket.on("error", () => undefined);
    await once(socket, "connect");
    expect(await timed(app.close())).toBeLessThan(SOON_MS);
  });

  it("lets a request in progress finish", async () => {
    const app = await startApp((instance) => {
      instance.get("/slow", async () => {
        await new Promise((resolve) => { setTimeout(resolve, 1000); });
        return "done";
      });
    });
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const answer = fetch(`${address}/slow`).then((response) => response.text());
    await new Promise((resolve) => { setTimeout(resolve, 200); });
    const closed = timed(app.close());
    expect(await answer).toBe("done");
    // Its connection could be used again, but must not be waited for.
    expect(await closed).toBeLessThan(SOON_MS);
  });

  it("gives up on a request that does not end", async () => {
    const app = await buildApp({ ...testConfig, drainTimeoutMs: 500 });
    app.get("/stuck", () => never());
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const answer = fetch(`${address}/stuck`).then(() => "answered", () => "cut off");
    await new Promise((resolve) => { setTimeout(resolve, 200); });
    expect(await timed(app.close())).toBeLessThan(SOON_MS);
    expect(await answer).toBe("cut off");
  });
});

/** The real process, with a stand-in for Google's API behind it. */
async function startServer() {
  const gemini = createFakeGemini();
  await new Promise<void>((resolve) => { gemini.listen(0, "127.0.0.1", resolve); });
  onTestFinished(() => {
    gemini.close();
    gemini.closeAllConnections();
  });
  const geminiUrl = `http://127.0.0.1:${String((gemini.address() as AddressInfo).port)}`;
  const child: ChildProcess = spawn(process.execPath, ["src/server.ts"], {
    cwd: join(import.meta.dirname, ".."),
    env: {
      PATH: process.env.PATH,
      ...testEnv,
      LOG_LEVEL: "info",
      PORT: "0",
      INTERNAL_PORT: "0",
      GOOGLE_GENERATIVE_AI_API_KEY: "fake",
      GOOGLE_GENERATIVE_AI_BASE_URL: geminiUrl,
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:1", // a collector that is down
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  onTestFinished(() => { child.kill("SIGKILL"); });
  const exited = once(child, "exit") as Promise<[number | null, NodeJS.Signals | null]>;
  const addresses: string[] = [];
  if (child.stdout) {
    createInterface(child.stdout).on("line", (line) => {
      const address = /listening at (http:[^"\s]+)/i.exec(line)?.[1];
      if (address !== undefined) addresses.push(address);
    });
  }
  // The internal listener comes first.
  await vi.waitFor(() => { expect(addresses).toHaveLength(2); }, 10_000);
  const url = addresses[1] ?? "";
  const send = async (path: string, body: object, token?: string, signal?: AbortSignal) =>
    fetch(url + path, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token !== undefined && { authorization: `Bearer ${token}` }),
      },
      body: JSON.stringify(body),
      ...(signal && { signal }),
    });
  return { child, exited, send };
}

it("on SIGTERM the server ends open turns, tells their clients, and exits with 0", async () => {
  const { child, exited, send } = await startServer();
  const signup = await send("/api/auth/signup", { email: uniqueEmail(), name: "Ada", password: PASSWORD });
  const { accessToken } = (await signup.json()) as { accessToken: string };
  const newProject = async () => {
    const response = await send("/api/projects", { name: "Demo" }, accessToken);
    return chatUrl(((await response.json()) as { id: string }).id);
  };
  const [first, second] = [await newProject(), await newProject()];

  // One turn has finished, one was aborted, and one is still going.
  const finished = await send(first, { message: "Hi" }, accessToken);
  expect(parseEvents(await finished.text()).at(-1)?.event).toBe("snapshot");
  const connection = new AbortController();
  const aborted = await send(first, { message: "[hang]" }, accessToken, connection.signal);
  await aborted.body?.getReader().read();
  connection.abort();
  const open = await send(second, { message: "[hang]" }, accessToken);
  const rest = open.text();
  await new Promise((resolve) => { setTimeout(resolve, 300); });

  const start = Date.now();
  child.kill("SIGTERM");
  expect(await exited).toEqual([0, null]);
  expect(Date.now() - start).toBeLessThan(SOON_MS);
  expect(parseEvents(await rest).at(-1)).toMatchObject({
    event: "error", data: { code: "SERVICE_UNAVAILABLE" },
  });
});
