import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { errorResponseSchema } from "@forge/shared";
import { expect, it } from "vitest";
import { startApp } from "../helpers.ts";

/** Sends the path byte for byte; `inject` and `fetch` would normalise `..` away. */
function rawGet(port: number, path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    request({ host: "127.0.0.1", port, path, agent: false }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => (body += chunk));
      response.on("end", () => { resolve({ status: response.statusCode ?? 0, body }); });
    })
      .on("error", reject)
      .end();
  });
}

async function listen() {
  let authRuns = 0;
  const app = await startApp((instance) => {
    instance.get(
      "/files/*",
      { onRequest: (_request, _reply, done) => { authRuns++; done(); } },
      () => ({ ok: true }),
    );
  });
  await app.listen({ host: "127.0.0.1", port: 0 });
  return { port: (app.server.address() as AddressInfo).port, authRuns: () => authRuns };
}

it.each([
  "/files/../secret",
  "/files/..",
  "/files/./a",
  "/files/%2e%2e/secret",
  "/files/%2E%2e/secret",
  "/files/.%2e/secret",
  "/files/..%2fsecret",
  "/files/a%2fb",
  "/files/..%5csecret",
  "/files/..\\secret",
  "/files/%252e%252e/secret",
  "/files/%0e%0e/secret",
  "/files/a%00",
  "/files/a%7f",
  "/nowhere/../files/a",
])("rejects %s before auth runs", async (path) => {
  const { port, authRuns } = await listen();
  const { status, body } = await rawGet(port, path);
  expect(status).toBe(400);
  expect(errorResponseSchema.parse(JSON.parse(body)).error.code).toBe("INVALID_PATH");
  expect(authRuns()).toBe(0);
});

it("rejects a malformed percent escape with the shared error body", async () => {
  const { port, authRuns } = await listen();
  const { status, body } = await rawGet(port, "/files/%zz");
  expect(status).toBe(400);
  expect(errorResponseSchema.parse(JSON.parse(body)).error.code).toBe("INVALID_PATH");
  expect(authRuns()).toBe(0);
});

it.each(["/files/a.b..c", "/files/.env.example", "/files/caf%C3%A9", "/files/a?next=../b"])(
  "allows %s",
  async (path) => {
    const { port, authRuns } = await listen();
    expect((await rawGet(port, path)).status).toBe(200);
    expect(authRuns()).toBe(1);
  },
);
