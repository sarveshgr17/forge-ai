import { randomUUID } from "node:crypto";
import {
  authResponseSchema,
  type DeployEvent,
  deployEventSchema,
  deployResponseSchema,
  previewRouteKey,
  previewRouteSchema,
  projectSchema,
  snapshotDetailSchema,
} from "../packages/shared/src/index.ts";
import Docker from "dockerode";
import type { Redis } from "ioredis";

export const apiUrl = `http://127.0.0.1:${process.env.API_PORT ?? "3000"}`;
export const previewPort = Number(process.env.PREVIEW_PORT ?? "3002");
export const webOrigin = `http://localhost:${process.env.WEB_PORT ?? "5173"}`;
export const docker = new Docker();

/** A new user, who can do what the web app will do. */
export async function signUp() {
  const send = async (method: string, path: string, body?: object, token?: string) =>
    fetch(apiUrl + path, {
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
  const { accessToken } = authResponseSchema.parse(await signup.json());
  const call = (method: string, path: string, body?: object) => send(method, path, body, accessToken);

  return {
    ...credentials,
    call,

    async createProject() {
      const response = await call("POST", "/api/projects", { name: "E2E" });
      return projectSchema.parse(await response.json());
    },

    async saveFile(projectId: string, path: string, content: string) {
      const url = `/api/projects/${projectId}/files`;
      const { id: baseSnapshotId } = snapshotDetailSchema.parse(await (await call("GET", url)).json());
      const response = await call("PUT", url, { path, content, baseSnapshotId });
      if (!response.ok) throw new Error(`Not saved: ${await response.text()}`);
    },

    /** Deploys, and returns every event until the stream ends. */
    async deploy(projectId: string): Promise<{ jobId: string; events: DeployEvent[] }> {
      const url = `/api/projects/${projectId}/deploy`;
      const response = await call("POST", url);
      if (response.status !== 202) throw new Error(`Not deployed: ${await response.text()}`);
      const { jobId } = deployResponseSchema.parse(await response.json());
      const stream = await (await call("GET", `${url}/${jobId}/stream`)).text();
      const events = stream.split("\n\n").flatMap((frame) => {
        const match = /^event: (.*)\ndata: (.*)$/.exec(frame);
        if (!match) return [];
        const data = JSON.parse(match[2] ?? "") as unknown;
        return [deployEventSchema.parse({ event: match[1], data })];
      });
      return { jobId, events };
    },
  };
}

export async function routeOf(redis: Redis, slug: string) {
  const route = await redis.get(previewRouteKey(slug));
  return route === null ? undefined : previewRouteSchema.parse(JSON.parse(route));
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

/** Runs a script on a sandbox's network, where the preview proxy is too. */
async function runOnNetworkOf(sessionId: string, script: string, args: string[]): Promise<string> {
  const container = await docker.createContainer({
    Image: "forge-sandbox:local",
    Cmd: ["node", "-e", script, "--", ...args],
    Tty: true, // plain output, without Docker's frame headers
    HostConfig: { NetworkMode: `forge-sandbox-${sessionId}` },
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

export async function getFrom(sessionId: string, url: string) {
  const output = await runOnNetworkOf(sessionId, GET, [url]);
  const [response] = JSON.parse(output) as { status: number; body: string }[];
  if (!response) throw new Error("No response");
  return response;
}
