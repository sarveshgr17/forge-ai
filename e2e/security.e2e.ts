import { createHmac, generateKeyPairSync, type KeyObject, sign } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attack, HOSTILE_CONFIG } from "./hostile-app.ts";
import { type Instance, startInstance } from "./instance.ts";
import {
  apiUrl, envOf, previewPort, runOn, sendRaw, serviceContainer, signUp, signUpVerified, type User, webOrigin,
} from "./stack.ts";

const webPort = Number(new URL(webOrigin).port);
const apiPort = Number(new URL(apiUrl).port);

let instance: Instance;
beforeAll(async () => {
  instance = await startInstance();
  return () => instance.close();
});

describe("roles", () => {
  let owner: User;
  let editor: User;
  let viewer: User;
  let project: string;
  const idOf = { owner: () => owner.id, editor: () => editor.id, viewer: () => viewer.id };

  beforeAll(async () => {
    [owner, editor, viewer] = await Promise.all([signUp(webOrigin), signUp(webOrigin), signUp(webOrigin)]);
    const { id } = await owner.createProject();
    project = `/api/projects/${id}`;
    for (const [{ email }, role] of [[editor, "EDITOR"], [viewer, "VIEWER"]] as const) {
      expect((await owner.call("POST", `${project}/members`, { email, role })).status).toBe(201);
    }
  });
  afterAll(() => project && owner.call("DELETE", project));

  const headId = async () => (await owner.head(project.split("/").at(-1) ?? "")).id;
  const state = async () =>
    Promise.all(["", "/members", "/files"].map(async (path) => (await owner.call("GET", project + path)).json()));

  /** Only owners may do these. */
  const manage = (self: string): [string, string, object?][] => [
    ["PATCH", "", { name: "Mine now" }],
    ["DELETE", ""],
    ["POST", "/members", { email: editor.email, role: "OWNER" }],
    ["PATCH", `/members/${self}`, { role: "OWNER" }],
    ["PATCH", `/members/${owner.id}`, { role: "VIEWER" }],
    ["DELETE", `/members/${owner.id}`],
  ];

  it("a viewer can read, and can change nothing", async () => {
    const before = await state();
    const baseSnapshotId = await headId();
    const refused: [string, string, object?][] = [
      ["PUT", "/files", { path: "src/App.tsx", content: "x", baseSnapshotId }],
      ["POST", `/snapshots/${baseSnapshotId}/restore`, { baseSnapshotId }],
      ["POST", "/chat/stream", { message: "Change it" }],
      ["POST", "/deploy"],
      ...manage(idOf.viewer()),
    ];
    for (const [method, path, body] of refused) {
      expect((await viewer.call(method, project + path, body)).status, `${method} ${path}`).toBe(403);
    }
    for (const path of ["", "/files", "/files/content?path=src%2FApp.tsx", "/snapshots", "/messages", "/members"]) {
      expect((await viewer.call("GET", project + path)).status, path).toBe(200);
    }
    expect(await state()).toEqual(before);
  });

  it("an editor can edit and restore, and cannot manage the project", async () => {
    const baseSnapshotId = await headId();
    const edit = { path: "src/new.ts", content: "export {};\n", baseSnapshotId };
    expect((await editor.call("PUT", `${project}/files`, edit)).status).toBe(200);
    const restore = { baseSnapshotId: await headId() };
    expect((await editor.call("POST", `${project}/snapshots/${baseSnapshotId}/restore`, restore)).status).toBe(201);

    const before = await state();
    for (const [method, path, body] of manage(idOf.editor())) {
      expect((await editor.call(method, project + path, body)).status, `${method} ${path}`).toBe(403);
    }
    expect(await state()).toEqual(before);
  });

  it("the last owner cannot go, and who is removed is out at once, with a token that is still valid", async () => {
    expect((await owner.call("DELETE", `${project}/members/me`)).status).toBe(409);
    expect((await owner.call("DELETE", `${project}/members/${editor.id}`)).status).toBe(204);
    expect((await editor.call("GET", project)).status).toBe(404);
    expect((await editor.call("GET", "/api/projects")).status).toBe(200);
  });
});

describe("sessions", () => {
  const post = (path: string, cookie: string, headers: Record<string, string> = {}) =>
    sendRaw(webPort, `/api/auth/${path}`, { method: "POST", headers: { cookie, ...headers } });
  const next = (answer: Awaited<ReturnType<typeof post>>) => answer.headers["set-cookie"]?.[0]?.split(";", 1)[0] ?? "";

  it("using a refresh token twice ends its whole family, and no other", async () => {
    const user = await signUp(webOrigin);
    const credentials = JSON.stringify({ email: user.email, password: user.password });
    const elsewhere = await sendRaw(webPort, "/api/auth/login", {
      method: "POST", headers: { "content-type": "application/json" }, body: credentials,
    });
    const first = user.refreshCookie;
    const rotated = await post("refresh", first);
    expect(rotated.status).toBe(200);
    const second = next(rotated);
    expect(second).not.toBe(first);

    expect((await post("refresh", first)).status).toBe(401); // the thief, or the victim
    expect((await post("refresh", second)).status).toBe(401); // and whoever has the newest
    expect((await post("refresh", next(elsewhere))).status).toBe(200);
  });

  it("signing out revokes the refresh token on the server, not just in the browser", async () => {
    const { refreshCookie } = await signUp(webOrigin);
    expect((await post("logout", refreshCookie)).status).toBe(204);
    expect((await post("refresh", refreshCookie)).status).toBe(401);
  });

  it("another site cannot use the refresh cookie", async () => {
    const { refreshCookie } = await signUp(webOrigin);
    for (const origin of ["https://evil.example", "null", `http://x.preview.localhost:${String(previewPort)}`]) {
      expect((await post("refresh", refreshCookie, { origin })).status, origin).toBe(403);
    }
    expect((await post("refresh", refreshCookie, { origin: webOrigin })).status).toBe(200);
  });

  describe("an access token", () => {
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const eddsa = (key: KeyObject) => (data: string) => sign(null, Buffer.from(data), key).toString("base64url");
    const token = (header: object, payload: object, signer: (data: string) => string) => {
      const data = `${encode(header)}.${encode(payload)}`;
      return `${data}.${signer(data)}`;
    };
    const now = () => Math.floor(Date.now() / 1000);
    const claims = (sub: string) => ({ sub, iss: "forge-api", aud: "forge-web", iat: now(), exp: now() + 600 });
    const statusOf = async (value: string) =>
      (await fetch(`${instance.url}/api/projects`, { headers: { authorization: `Bearer ${value}` } })).status;

    it("is refused if it is forged, altered, expired, for someone else, or of another algorithm", async () => {
      const victim = await signUp(instance.url);
      const { privateKey, publicKey } = instance.jwt;
      const EDDSA = { alg: "EdDSA" };
      const good = claims(victim.id);
      // Made here, so that each token below is wrong in one way only.
      expect(await statusOf(token(EDDSA, good, eddsa(privateKey)))).toBe(200);
      expect(await statusOf(victim.accessToken)).toBe(200);

      const attacker = generateKeyPairSync("ed25519");
      const [header = "", , signature = ""] = victim.accessToken.split(".");
      // The public key as a secret, in each form that a library could take it.
      const secrets = [
        publicKey.export({ format: "pem", type: "spki" }),
        publicKey.export({ format: "der", type: "spki" }),
        Buffer.from(publicKey.export({ format: "jwk" }).x ?? "", "base64url"),
        "",
      ];
      const hs256 = secrets.map((secret) =>
        token({ alg: "HS256" }, good, (data) => createHmac("sha256", secret).update(data).digest("base64url")));
      const jwk = attacker.publicKey.export({ format: "jwk" });
      const bad: Record<string, string> = {
        "another key": token(EDDSA, good, eddsa(attacker.privateKey)),
        "a key that it brings along": token({ ...EDDSA, jwk }, good, eddsa(attacker.privateKey)),
        "other claims under a real signature": `${header}.${encode({ ...good, exp: now() + 9999 })}.${signature}`,
        "no signature": `${header}.${encode(good)}.`,
        "alg none": token({ alg: "none" }, good, () => ""),
        "alg NONE": token({ alg: "NONE" }, good, () => ""),
        expired: token(EDDSA, { ...good, exp: now() - 1 }, eddsa(privateKey)),
        "no expiry": token(EDDSA, { ...good, exp: undefined }, eddsa(privateKey)),
        "another issuer": token(EDDSA, { ...good, iss: "evil" }, eddsa(privateKey)),
        "another audience": token(EDDSA, { ...good, aud: "forge-preview-ticket" }, eddsa(privateKey)),
        ...Object.fromEntries(hs256.map((value, i) => [`HS256 with the public key (${String(i)})`, value])),
      };
      for (const [name, value] of Object.entries(bad)) expect(await statusOf(value), name).toBe(401);
    });

    it("of one API does not work at another with a different key", async () => {
      const user = await signUp(webOrigin);
      expect(await statusOf(user.accessToken)).toBe(401);
    });
  });
});

describe("path traversal", () => {
  const paths = [
    "/api/projects/../auth/login", "/api/projects/%2e%2e/auth/login", "/api/projects/%2E%2E/auth",
    "/api/projects/..%2fauth", "/api/projects/%2e%2e%2f%2e%2e%2finternal", "/api/projects/a%2fb", "/api/projects/a%5cb",
    "/api/projects/..\\auth", "/api/projects/%252e%252e/auth", "/api/projects/%0e", "/api/projects/%00",
    "/api/../internal/sandboxes/reconcile", "/api/%2e%2e/metrics", "/api/..%2fmetrics", "/x/../api/projects",
    "/../../etc/passwd", "/%2e%2e/%2e%2e/etc/passwd", "/assets/../../nginx.conf", "/assets/%2e%2e%2f%2e%2e%2fetc/passwd",
  ];

  it.each([["Nginx", webPort], ["the API", apiPort]])("is refused by %s, before anyone asks who is calling", async (_name, port) => {
    for (const path of paths) {
      const answer = await sendRaw(port, path);
      // 401 or 404 would mean that the path got as far as a route.
      expect(answer.status, path).toBe(400);
      expect(answer.body, path).not.toMatch(/root:|<div id="root">/);
    }
  });

  it("is refused in the names of files too", async () => {
    const user = await signUp(webOrigin);
    const { id } = await user.createProject();
    const { id: baseSnapshotId } = await user.head(id);
    for (const path of ["../x", "src/../../x", "/etc/passwd", "%2e%2e/x", "a\\..\\x", "a%0eb", "a\u000eb", ""]) {
      const saved = await user.call("PUT", `/api/projects/${id}/files`, { path, content: "x", baseSnapshotId });
      expect(saved.status, path).toBe(400);
      const read = await user.call("GET", `/api/projects/${id}/files/content?path=${encodeURIComponent(path)}`);
      expect(read.status, path).toBe(400);
    }
    expect((await user.head(id)).id).toBe(baseSnapshotId);
    await user.call("DELETE", `/api/projects/${id}`);
  });
});

describe("internal endpoints", () => {
  const SESSION = "/internal/sandboxes/0190a5b0-0000-7000-8000-000000000000";
  const ENDPOINTS: [string, string][] = [
    ["GET", "/metrics"], ["POST", "/internal/sandboxes/reconcile"], ["GET", `${SESSION}/files`],
    ["GET", `${SESSION}/changes`], ["POST", `${SESSION}/status`], ["POST", `${SESSION}/activity`],
  ];

  it("do not exist on any public port, even for someone who has the tokens", async () => {
    const env = envOf((await serviceContainer("api")).info);
    for (const [method, path] of ENDPOINTS) {
      const token = path === "/metrics" ? env.METRICS_TOKEN : env.INTERNAL_API_TOKEN;
      const headers = { authorization: `Bearer ${token ?? ""}` };
      expect((await sendRaw(apiPort, path, { method, headers })).status, path).toBe(404);
      expect((await sendRaw(previewPort, path, { method, headers })).status, path).toBe(404);
      // Nginx has the app's page for any path but /api, and nothing else.
      const { status, body } = await sendRaw(webPort, path, { method, headers });
      if (method === "GET") expect(body, path).toContain('<div id="root">');
      else expect(status, path).toBe(405);
      expect(body, path).not.toMatch(/forge_http|process_cpu|sessionId|snapshotId/);
    }
  });

  it("refuse whoever has no token, a wrong one, or that of another service", async () => {
    const env = envOf((await serviceContainer("api")).info);
    const { INTERNAL_API_TOKEN: runner = "", PREVIEW_API_TOKEN: proxy = "", METRICS_TOKEN: metrics = "" } = env;
    const wrong = "x".repeat(runner.length);
    const files = `${SESSION}/files`;
    const activity = `${SESSION}/activity`;
    const cases: [string, string, string, number][] = [
      ...ENDPOINTS.flatMap(([method, path]): [string, string, string, number][] =>
        ["", wrong, runner.slice(0, -1)].map((token) => [method, path, token, 401])),
      ["GET", files, proxy, 401], ["GET", files, metrics, 401],
      ["GET", "/metrics", runner, 401], ["GET", "/metrics", proxy, 401],
      ["POST", activity, runner, 401], ["POST", activity, metrics, 401],
      // The right ones get through: there is no such sandbox.
      ["GET", files, runner, 404], ["POST", activity, proxy, 404], ["GET", "/metrics", metrics, 200],
    ];
    const script = `
      const cases = JSON.parse(process.argv[1]);
      Promise.all(cases.map(([method, path, token]) => fetch("http://api:3001" + path, {
        method, headers: token ? { authorization: "Bearer " + token } : {},
      }).then((response) => response.status))).then((all) => console.log(JSON.stringify(all)));`;
    const statuses = JSON.parse(await runOn("forge-ai_default", script, [JSON.stringify(cases)])) as number[];
    // Without the tokens, so that they are not in the output of a failed test.
    const named = cases.map(([method, path, , expected], i) => ({ i, method, path, status: expected }));
    expect(named.map((one, i) => ({ ...one, status: statuses[i] }))).toEqual(named);
  });
});

describe("a hostile project in a sandbox", () => {
  let user: User;
  let projectId: string;
  let preview: Awaited<ReturnType<User["openPreview"]>>;

  beforeAll(async () => {
    user = await signUpVerified(webOrigin);
    projectId = (await user.createProject()).id;
    await user.saveFile(projectId, "vite.config.ts", HOSTILE_CONFIG);
    preview = await user.openPreview(projectId);
  });
  afterAll(() => projectId && user.call("DELETE", `/api/projects/${projectId}`));

  const each = (targets: string[], result: string | number) =>
    Object.fromEntries(targets.map((target) => [target, result]));

  /** Where our own services listen, on every network that they are on. */
  async function serviceAddresses(): Promise<string[]> {
    const ports = { postgres: [5432], redis: [6379], rustfs: [9000], api: [3000, 3001], runner: [9464], "docker-socket-proxy": [2375] };
    const found = await Promise.all(Object.entries(ports).map(async ([service, list]) => {
      const { info } = await serviceContainer(service);
      return Object.values(info.NetworkSettings.Networks).flatMap(({ IPAddress }) =>
        list.map((port) => `${IPAddress}:${String(port)}`));
    }));
    return found.flat();
  }

  it("has no route to cloud metadata, private networks, our services or the internet", async () => {
    // Its only neighbours. This shows that the attack itself works.
    const proxy = `${preview.proxyAddress}:3002`;
    expect(await attack(preview, "connect", [proxy])).toEqual({ [proxy]: "open" });

    const services = await serviceAddresses();
    expect(services.length).toBeGreaterThanOrEqual(8);
    const targets = [
      "169.254.169.254:80", "169.254.170.2:80", "100.100.100.200:80", "100.64.0.1:443",
      "10.0.0.1:443", "172.16.0.1:443", "172.31.255.254:443", "192.168.0.1:443", "1.1.1.1:443", ...services,
    ];
    expect(await attack(preview, "connect", targets)).toEqual(each(targets, "ENETUNREACH"));
  });

  it("cannot get there through the egress proxy", async () => {
    expect(await attack(preview, "tunnel", ["registry.npmjs.org:443"])).toEqual({ "registry.npmjs.org:443": 200 });
    const targets = [
      "169.254.169.254:80", "169.254.169.254:443", "metadata.google.internal:443", "10.0.0.1:443", "example.com:443",
      ...(await serviceAddresses()),
    ];
    expect(await attack(preview, "tunnel", targets)).toEqual(each(targets, 403));
  });

  it("gets no metrics from the preview proxy, which is on its network", async () => {
    const answer = await attack(preview, "ask", { host: preview.proxyAddress, port: 9464, path: "/metrics", headers: {} });
    expect(answer).toMatchObject({ status: 401, body: "" });
  });

  it("finds no secret of ours in any process", async () => {
    const env = envOf((await serviceContainer("api")).info);
    const found = (await attack(preview, "secrets")) as string;
    expect(found).toContain("npm_lifecycle_event"); // it did look
    expect(found).not.toMatch(/DATABASE_URL|REDIS_URL|S3_|JWT_|PREVIEW_SECRET|_TOKEN|GOOGLE_|STRIPE_|X-Amz/);
    const secrets = [
      "DATABASE_URL", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY", "INTERNAL_API_TOKEN", "PREVIEW_API_TOKEN",
      "PREVIEW_SECRET", "METRICS_TOKEN", "JWT_PRIVATE_KEY", "GOOGLE_GENERATIVE_AI_API_KEY",
    ];
    // By name only, for the same reason as above.
    expect(secrets.filter((name) => env[name] && found.includes(env[name]))).toEqual([]);
  });
});
