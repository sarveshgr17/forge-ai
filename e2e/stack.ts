import { randomUUID } from "node:crypto";
import { type IncomingHttpHeaders, request } from "node:http";
import {
  authResponseSchema,
  type DeployEvent,
  deployEventSchema,
  deployResponseSchema,
  previewRouteKey,
  previewRouteSchema,
  previewTicketResponseSchema,
  projectSchema,
  snapshotDetailSchema,
} from "../packages/shared/src/index.ts";
import Docker from "dockerode";
import type { Redis } from "ioredis";
import { expect, vi } from "vitest";

export const apiUrl = `http://127.0.0.1:${process.env.API_PORT ?? "3000"}`;
export const previewPort = Number(process.env.PREVIEW_PORT ?? "3002");
export const webOrigin = `http://localhost:${process.env.WEB_PORT ?? "5173"}`;
export const docker = new Docker();

export interface Answer { status: number; headers: IncomingHttpHeaders; body: string }

/** Not `fetch`, which tidies up paths and cannot set `Host`. */
export const sendRaw = (
  port: number,
  path: string,
  { method = "GET", headers = {}, body = "" }: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<Answer> =>
  new Promise((resolve, reject) => {
    const outgoing = request({ host: "127.0.0.1", port, path, method, headers, agent: false }, (response) => {
      let text = "";
      response.setEncoding("utf8").on("data", (chunk: string) => { text += chunk; });
      response.on("end", () => {
        resolve({ status: response.statusCode ?? 0, headers: response.headers, body: text });
      });
    });
    outgoing.on("error", reject);
    outgoing.end(body);
  });

/** Asks the preview proxy. Not every system resolves *.localhost, so the name goes in `Host`. */
export function askPreview(url: string, options: Parameters<typeof sendRaw>[2] = {}): Promise<Answer> {
  const { host, pathname, search } = new URL(url);
  return sendRaw(previewPort, pathname + search, { ...options, headers: { host, ...options.headers } });
}

/** The `name=value` of the first cookie that an answer sets. */
export const cookieOf = (answer: { headers: IncomingHttpHeaders }) =>
  answer.headers["set-cookie"]?.[0]?.split(";", 1)[0] ?? "";

const MAILPIT = `http://127.0.0.1:${process.env.MAILPIT_PORT ?? "8025"}`;
const WAIT = { timeout: 15_000, interval: 250 };

/** The token in the newest email to an address with this subject. */
export const tokenFor = (email: string, subject: RegExp) =>
  vi.waitFor(async () => {
    const found = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`);
    const { messages } = (await found.json()) as { messages: { ID: string; Subject: string }[] };
    const id = messages.find(({ Subject }) => subject.test(Subject))?.ID;
    if (id === undefined) throw new Error("The email has not arrived");
    const { Text } = (await (await fetch(`${MAILPIT}/api/v1/message/${id}`)).json()) as { Text: string };
    const token = /https?:\/\/\S+#(\S+)/.exec(Text)?.[1];
    if (token === undefined) throw new Error("No link in the email");
    expect(Text).toContain(webOrigin);
    return token;
  }, WAIT);

/** Confirm through the same public API that issued the link. */
export async function signUpVerified(base = apiUrl) {
  const user = await signUp(base);
  const token = await tokenFor(user.email, /Confirm/);
  const response = await user.call("POST", "/api/auth/verify-email", { token });
  if (response.status !== 204) throw new Error(`Email not confirmed: ${await response.text()}`);
  return user;
}

export type User = Awaited<ReturnType<typeof signUp>>;

/** A new user, who can do what the web app can. `base` is the API, or an Nginx in front of it. */
export async function signUp(base = apiUrl) {
  const send = async (method: string, path: string, body?: object, token?: string) =>
    fetch(base + path, {
      method,
      headers: {
        ...(body && { "content-type": "application/json" }),
        ...(token !== undefined && { authorization: `Bearer ${token}` }),
      },
      ...(body && { body: JSON.stringify(body) }),
    });

  const credentials = { email: `e2e-${randomUUID()}@example.com`, password: randomUUID() };
  const signup = await send("POST", "/api/auth/signup", { ...credentials, name: "E2E" });
  if (!signup.ok) throw new Error(`Signup failed: ${await signup.text()}`);
  const { accessToken, user: { id } } = authResponseSchema.parse(await signup.json());
  const refreshCookie = signup.headers.getSetCookie()[0]?.split(";", 1)[0] ?? "";
  const call = (method: string, path: string, body?: object) => send(method, path, body, accessToken);

  return {
    ...credentials,
    id,
    accessToken,
    refreshCookie,
    call,

    async createProject() {
      const response = await call("POST", "/api/projects", { name: "E2E" });
      return projectSchema.parse(await response.json());
    },

    async saveFile(projectId: string, path: string, content: string) {
      const url = `/api/projects/${projectId}/files`;
      const { id: baseSnapshotId } = await this.head(projectId);
      const response = await call("PUT", url, { path, content, baseSnapshotId });
      if (!response.ok) throw new Error(`Not saved: ${await response.text()}`);
    },

    async head(projectId: string) {
      return snapshotDetailSchema.parse(await (await call("GET", `/api/projects/${projectId}/files`)).json());
    },

    /** Deploys, and opens the preview as a browser does: with a ticket, for a cookie. */
    async openPreview(projectId: string) {
      const { jobId, events } = await this.deploy(projectId);
      const last = events.at(-1);
      if (last?.event !== "ready") throw new Error(`Not ready: ${JSON.stringify(last)}`);
      const { slug } = last.data;
      const ticketUrl = await this.ticketUrl(projectId);
      const cookie = cookieOf(await askPreview(ticketUrl));
      return { jobId, slug, origin: new URL(ticketUrl).origin, cookie, ticketUrl, proxyAddress: await proxyAddressFor(slug) };
    },

    async ticketUrl(projectId: string) {
      const response = await call("POST", `/api/projects/${projectId}/preview-ticket`);
      return previewTicketResponseSchema.parse(await response.json()).url;
    },

    async startDeploy(projectId: string) {
      const url = `/api/projects/${projectId}/deploy`;
      const response = await call("POST", url);
      if (response.status !== 202) throw new Error(`Not deployed: ${await response.text()}`);
      const { jobId } = deployResponseSchema.parse(await response.json());
      return jobId;
    },

    async followDeploy(projectId: string, jobId: string): Promise<DeployEvent[]> {
      const response = await call("GET", `/api/projects/${projectId}/deploy/${jobId}/stream`);
      if (!response.ok) throw new Error(`No deploy stream: ${await response.text()}`);
      const stream = await response.text();
      return stream.split("\n\n").flatMap((frame) => {
        const match = /^event: (.*)\ndata: (.*)$/.exec(frame);
        if (!match) return [];
        const data = JSON.parse(match[2] ?? "") as unknown;
        return [deployEventSchema.parse({ event: match[1], data })];
      });
    },

    async deploy(projectId: string) {
      const jobId = await this.startDeploy(projectId);
      return { jobId, events: await this.followDeploy(projectId, jobId) };
    },
  };
}

export async function routeOf(redis: Redis, slug: string) {
  const route = await redis.get(previewRouteKey(slug));
  return route === null ? undefined : previewRouteSchema.parse(JSON.parse(route));
}

/** The container of a service in docker-compose.yml. */
export async function serviceContainer(service: string) {
  const label = ["com.docker.compose.project=forge-ai", `com.docker.compose.service=${service}`];
  const [found] = await docker.listContainers({ all: true, filters: { label } });
  if (!found) throw new Error(`${service} does not exist`);
  const container = docker.getContainer(found.Id);
  return { container, info: await container.inspect() };
}

export const envOf = ({ Config }: { Config: { Env: string[] } }): Record<string, string> =>
  Object.fromEntries(Config.Env.map((pair) => {
    const at = pair.indexOf("=");
    return [pair.slice(0, at), pair.slice(at + 1)];
  }));

/** The preview proxy's address on the network of a sandbox. */
async function proxyAddressFor(slug: string): Promise<string> {
  const { info } = await serviceContainer("preview-proxy");
  const [network] = await docker.listNetworks({ filters: { label: [`forge.slug=${slug}`] } });
  const address = info.NetworkSettings.Networks[network?.Name ?? ""]?.IPAddress;
  if (!address) throw new Error("The preview proxy is not on the sandbox's network");
  return address;
}

/** Names of the containers and networks that exist for a sandbox. */
export async function resourcesOf(sessionId: string): Promise<string[]> {
  const filters = { name: [`forge-sandbox-${sessionId}`] };
  const [containers, networks] = await Promise.all([
    docker.listContainers({ all: true, filters }),
    docker.listNetworks({ filters }),
  ]);
  return [...containers.flatMap(({ Names }) => Names), ...networks.map(({ Name }) => Name)];
}

/** Runs a script in a new container on a network. */
export async function runOn(network: string, script: string, args: string[]): Promise<string> {
  const container = await docker.createContainer({
    Image: "forge-sandbox:local",
    Cmd: ["node", "-e", script, "--", ...args],
    Tty: true, // plain output, without Docker's frame headers
    HostConfig: { NetworkMode: network },
  });
  try {
    await container.start();
    // A stream, because dockerode would parse the JSON in a plain answer.
    const chunks: Buffer[] = [];
    for await (const chunk of await container.logs({ stdout: true, stderr: true, follow: true })) {
      chunks.push(chunk as Buffer);
    }
    return Buffer.concat(chunks).toString();
  } finally {
    await container.remove({ force: true });
  }
}

const GET = `Promise.all(process.argv.slice(1).map(async (url) => {
  const response = await fetch(url);
  return { status: response.status, body: await response.text() };
})).then((all) => console.log(JSON.stringify(all)))`;

/** From a sandbox's own network, where the preview proxy is too. */
export async function getFrom(sessionId: string, url: string) {
  const output = await runOn(`forge-sandbox-${sessionId}`, GET, [url]);
  const [response] = JSON.parse(output) as { status: number; body: string }[];
  if (!response) throw new Error("No response");
  return response;
}
