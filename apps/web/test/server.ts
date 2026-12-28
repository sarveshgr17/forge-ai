import { randomUUID } from "node:crypto";
import type {
  Billing,
  ChatEvent,
  ChatMessage,
  DeployEvent,
  ErrorCode,
  Project,
  ProjectMember,
  ProjectRole,
  PublishEvent,
  PublishState,
  SavedPreferences,
  Snapshot,
  SnapshotSource,
} from "@forge/shared";
import { ERROR_STATUS } from "@forge/shared";

const NOW = "2026-12-25T12:00:00.000Z";
export const ADA = { id: randomUUID(), email: "ada@example.com", name: "Ada", createdAt: NOW, isEmailVerified: true };
export const BOB = { userId: randomUUID(), email: "bob@example.com", name: "Bob" };

export const SLUG = "abcdefghijklmnopqrstuvwx";

export const failure = (code: ErrorCode, message: string = code) =>
  Response.json({ error: { code, message } }, { status: ERROR_STATUS[code] });

/** A response that a test writes to while the app reads it. */
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- checks what tests push
export function eventStream<Event extends ChatEvent | DeployEvent | PublishEvent>() {
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  const body = new ReadableStream<Uint8Array>({ start(c) { controller = c; } });
  const encoder = new TextEncoder();
  return {
    response: new Response(body, { headers: { "content-type": "text/event-stream" } }),
    push: ({ event, data }: Event) =>
      controller?.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)),
    end: () => controller?.close(),
    fail: (error: Error = new TypeError("network error")) => controller?.error(error),
  };
}

interface Call { method: string; path: string; body: unknown; signal: AbortSignal | null | undefined }
type Handler = (call: Call) => Response | Promise<Response>;
type Files = Record<string, string>;

const hash = (content: string) => Buffer.from(content).toString("hex").padEnd(64, "0").slice(-64);

/** One project, with the rules of the API that the web app relies on. */
export class FakeProject {
  readonly id = randomUUID();
  name: string;
  role: ProjectRole;
  history: (Snapshot & { files: Files })[] = [];
  messages: ChatMessage[] = [];
  members: ProjectMember[];

  constructor(name: string, role: ProjectRole, files: Files) {
    this.name = name;
    this.role = role;
    this.members = [
      { userId: ADA.id, email: ADA.email, name: ADA.name, role },
      { ...BOB, role: role === "OWNER" ? "EDITOR" : "OWNER" },
    ];
    this.commit("SEED", files);
  }

  get head() {
    const head = this.history.at(-1);
    if (!head) throw new Error("No head");
    return head;
  }

  commit(source: SnapshotSource, files: Files, restoredFromId: string | null = null): Snapshot {
    const snapshot = {
      id: randomUUID(),
      projectId: this.id,
      version: this.history.length + 1,
      source,
      parentId: this.history.at(-1)?.id ?? null,
      restoredFromId,
      authorId: ADA.id,
      createdAt: NOW,
    };
    this.history.push({ ...snapshot, files });
    return snapshot;
  }

  /** What the API saves when a turn is over. */
  addTurn(user: string, assistant: string, extra: Partial<ChatMessage> = {}): void {
    const turnId = randomUUID();
    const base = { turnId, status: "COMPLETED", snapshotId: null, createdAt: NOW, ...extra } as const;
    const seq = this.messages.length + 1;
    this.messages.push(
      { ...base, id: randomUUID(), seq, role: "USER", content: user, authorId: ADA.id, snapshotId: null },
      { ...base, id: randomUUID(), seq: seq + 1, role: "ASSISTANT", content: assistant, authorId: null },
    );
  }

  detail(id = this.head.id) {
    const snapshot = this.history.find((one) => one.id === id);
    if (!snapshot) return failure("NOT_FOUND");
    const files = Object.entries(snapshot.files).map(([path, content]) => ({
      path, sha256: hash(content), sizeBytes: content.length,
    }));
    return Response.json({ ...snapshot, files });
  }

  toJSON(): Project {
    const { id, name, role, head } = this;
    return { id, name, role, headSnapshotId: head.id, createdAt: NOW, updatedAt: NOW };
  }
}

export class FakeServer {
  projects: FakeProject[] = [];
  billing: Billing = {
    isEnabled: false,
    subscription: { plan: "FREE", status: "ACTIVE", currentPeriodEnd: null, cancelAtPeriodEnd: false },
    usage: { usedTokens: 250_000, limitTokens: 1_000_000 },
  };
  isSignedIn = true;
  user = ADA;
  preferences: SavedPreferences = {};
  publish: PublishState = { live: null, latest: null };
  hasPreview = false;
  readonly calls: Call[] = [];
  /** Answers by "METHOD path", where the path may leave out `/api/projects/<id>`. */
  readonly on = new Map<string, Handler>();

  addProject(name = "Shop", role: ProjectRole = "OWNER", files?: Files): FakeProject {
    const project = new FakeProject(name, role, files ?? {
      "package.json": "{}",
      "src/App.tsx": `// ${name}`,
      "src/main.tsx": "main",
    });
    this.projects.push(project);
    return project;
  }

  callsTo(route: string): Call[] {
    return this.calls.filter(({ method, path }) => `${method} ${path}`.endsWith(route));
  }

  readonly fetch = async (url: string, init: RequestInit = {}): Promise<Response> => {
    const { method = "GET", signal } = init;
    signal?.throwIfAborted();
    const body: unknown = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    const { pathname, searchParams } = new URL(url, "http://localhost");
    const call: Call = { method, path: pathname, body, signal };
    this.calls.push(call);
    const local = pathname.replace(/^\/api\/projects\/[^/]+/, "");
    const handler = this.on.get(`${method} ${pathname}`) ?? this.on.get(`${method} ${local}`);
    if (handler) return handler(call);
    return this.answer(call, local, searchParams);
  };

  private answer({ method, path, body }: Call, local: string, query: URLSearchParams): Response {
    const session = () => Response.json({ user: this.user, accessToken: "token" });
    const none = () => new Response(null, { status: 204 });
    switch (`${method} ${path}`) {
      case "POST /api/auth/refresh": return this.isSignedIn ? session() : failure("UNAUTHENTICATED");
      case "POST /api/auth/login":
      case "POST /api/auth/signup": return session();
      case "POST /api/auth/logout": return none();
      case "GET /api/auth/account/preferences": return Response.json(this.preferences);
      case "PATCH /api/auth/account/preferences":
        this.preferences = { ...this.preferences, ...(body as SavedPreferences) };
        return Response.json(this.preferences);
      case "PATCH /api/auth/account":
        this.user = { ...this.user, ...(body as { name: string }) };
        return Response.json(this.user);
      case "DELETE /api/auth/account":
        this.isSignedIn = false;
        return none();
      case "POST /api/auth/verify-email":
        this.user = { ...this.user, isEmailVerified: true };
        return none();
      case "POST /api/auth/verify-email/resend":
      case "POST /api/auth/reset-password":
      case "POST /api/auth/account/password":
      case "POST /api/auth/account/sign-out-others": return none();
      case "POST /api/auth/forgot-password":
      case "POST /api/auth/account/email": return new Response(null, { status: 202 });
      case "GET /api/billing": return Response.json(this.billing);
      case "GET /api/projects": return Response.json(this.projects);
      case "POST /api/projects":
        return Response.json(this.addProject((body as { name: string }).name), { status: 201 });
    }
    const project = this.projects.find(({ id }) => path.startsWith(`/api/projects/${id}`));
    if (!project) return failure("NOT_FOUND", "Project not found");
    const input = (body ?? {}) as Record<string, string>;
    const isStale = input.baseSnapshotId !== project.head.id;
    const [, list, restored, action] = local.split("/");
    if (list === "snapshots" && restored !== undefined && action === undefined) return project.detail(restored);
    if (action === "restore" && method === "POST") {
      if (isStale) return failure("STALE_SNAPSHOT");
      const target = project.history.find(({ id }) => id === restored);
      if (!target) return failure("NOT_FOUND");
      return Response.json(project.commit("RESTORE", target.files, target.id), { status: 201 });
    }
    switch (`${method} ${local}`) {
      case "GET ": return Response.json(project);
      case "PATCH ":
        project.name = input.name ?? "";
        return Response.json(project);
      case "DELETE ":
        this.projects = this.projects.filter((one) => one !== project);
        return none();
      case "GET /members": return Response.json(project.members);
      case "GET /files": return project.detail();
      case "GET /files/content": {
        const file = query.get("path") ?? "";
        const snapshot = project.history.find(({ id }) => id === query.get("snapshotId")) ?? project.head;
        const content = snapshot.files[file];
        if (content === undefined) return failure("NOT_FOUND");
        return Response.json({
          path: file, content, sha256: hash(content), sizeBytes: content.length, snapshotId: snapshot.id,
        });
      }
      case "PUT /files": {
        if (isStale) return failure("STALE_SNAPSHOT");
        const { path: file = "", content = "" } = input;
        return Response.json(project.commit("MANUAL", { ...project.head.files, [file]: content }));
      }
      case "DELETE /files":
      case "POST /files/move": {
        if (isStale) return failure("STALE_SNAPSHOT");
        const { path: file = "", newPath } = input;
        const { [file]: content = "", ...rest } = project.head.files;
        return Response.json(project.commit("MANUAL", newPath === undefined ? rest : { ...rest, [newPath]: content }));
      }
      case "GET /download":
        return new Response("PK", { headers: { "content-disposition": 'attachment; filename="shop.zip"' } });
      case "GET /snapshots":
        return Response.json(query.has("before") ? [] : project.history.toReversed());
      case "GET /messages":
        return Response.json(query.has("before") ? [] : project.messages.toReversed());
      case "POST /preview-ticket":
        if (!this.hasPreview) return failure("NOT_FOUND", "This project has no running preview");
        return Response.json({
          url: `http://${SLUG}.preview.localhost:3002/__forge/open?ticket=${randomUUID()}`,
          expiresAt: NOW,
        });
      case "GET /publish": return Response.json(this.publish);
      case "DELETE /publish":
        this.publish = { live: null, latest: null };
        return none();
      case "DELETE /deploy":
        this.hasPreview = false;
        return none();
      case "POST /deploy": return Response.json({ jobId: "job-1" }, { status: 202 });
    }
    throw new Error(`Not faked: ${method} ${path}`);
  }
}
