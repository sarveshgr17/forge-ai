import {
  APP_SESSION_HEADER,
  appSignInSchema,
  appSignUpSchema,
  DomainError,
  filePathSchema,
  listRecordsSchema,
  saveRecordSchema,
} from "@forge/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { App, AppData } from "../modules/app-data/service.ts";
import type { Publications } from "../modules/projects/publications.ts";
import { isId } from "../plugins/project-access.ts";

const APP = "/internal/apps/:environment/:name";
const PROXY = { config: { caller: "preview-proxy" } } as const;
const PROXY_WITH_BODY = { ...PROXY, bodyLimit: 100 * 1024 } as const;

type AppRequest = FastifyRequest<{ Params: { environment: string; name: string } }>;
interface ItemParams { Params: { environment: string; name: string; collection: string; id: string } }

const TYPES: Readonly<Record<string, string>> = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  json: "application/json",
  webmanifest: "application/manifest+json",
  txt: "text/plain; charset=utf-8",
  xml: "application/xml",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  mp3: "audio/mpeg",
  mp4: "video/mp4",
  webm: "video/webm",
  wasm: "application/wasm",
  pdf: "application/pdf",
};

/**
 * What the preview proxy asks for on behalf of the people who use generated apps. It says which
 * app they are in, and it has checked that they may open it.
 */
export function registerAppRoutes(
  internal: FastifyInstance,
  { publications, appData }: { publications: Publications; appData: AppData },
): void {
  internal.get<{ Params: { name: string }; Querystring: { path?: string } }>(
    "/internal/sites/:name/files",
    PROXY,
    async (request, reply) => {
      const path = (request.query.path ?? "").replace(/^\/+|\/+$/g, "");
      if (path !== "" && !filePathSchema.safeParse(path).success) throw new DomainError("NOT_FOUND", "Not found");
      const file = await publications.read(request.params.name, path);
      const extension = file.path.split(".").at(-1)?.toLowerCase() ?? "";
      // Vite puts a hash of the content in these names, so what is there never changes.
      const isForever = /^assets\/.+-[\w-]{8}\.\w+$/.test(file.path);
      const etag = `"${file.sha256}"`;
      reply.headers({
        "content-type": TYPES[extension] ?? "application/octet-stream",
        "cache-control": isForever ? "public, max-age=31536000, immutable" : "no-cache",
        etag,
      });
      if (request.headers["if-none-match"] === etag) return reply.code(304).send();
      return reply.send(file.content);
    },
  );

  const tokenOf = (request: FastifyRequest) => {
    const token = request.headers[APP_SESSION_HEADER];
    return typeof token === "string" ? token : undefined;
  };
  const open = ({ params: { environment, name } }: AppRequest): Promise<App> => {
    if (environment !== "live" && environment !== "preview") throw new DomainError("NOT_FOUND", "Not found");
    return appData.open(environment === "live" ? "LIVE" : "PREVIEW", name);
  };
  /** The app, and who is signed in to it. */
  const enter = async (request: AppRequest) => {
    const app = await open(request);
    return { app, user: await appData.userOf(app, tokenOf(request)) };
  };
  /** The proxy makes a cookie of it. An empty one takes the cookie away. */
  const keep = (reply: FastifyReply, token: string) => reply.header(APP_SESSION_HEADER, token);
  const itemOf = ({ collection: name, id }: ItemParams["Params"]) => {
    if (!isId(id)) throw new DomainError("NOT_FOUND", "This item does not exist");
    return { name, id };
  };

  internal.get<{ Params: { environment: string; name: string } }>(
    `${APP}/auth/me`,
    PROXY,
    async (request) => ({ user: appData.describe((await enter(request)).user) }),
  );
  internal.post<{ Params: { environment: string; name: string } }>(
    `${APP}/auth/sign-up`,
    PROXY_WITH_BODY,
    async (request, reply) => {
      const app = await open(request);
      const { user, token } = await appData.signUp(app, appSignUpSchema.parse(request.body));
      keep(reply, token).code(201);
      return { user };
    },
  );
  internal.post<{ Params: { environment: string; name: string } }>(
    `${APP}/auth/sign-in`,
    PROXY_WITH_BODY,
    async (request, reply) => {
      const app = await open(request);
      const { user, token } = await appData.signIn(app, appSignInSchema.parse(request.body));
      keep(reply, token);
      return { user };
    },
  );
  internal.post<{ Params: { environment: string; name: string } }>(
    `${APP}/auth/sign-out`,
    PROXY_WITH_BODY,
    async (request, reply) => {
      await appData.signOut(tokenOf(request));
      return keep(reply, "").code(204).send();
    },
  );

  internal.get<ItemParams>(`${APP}/data/:collection`, PROXY, async (request) => {
    const input = listRecordsSchema.parse(request.query);
    const { app, user } = await enter(request);
    return appData.list(app, request.params.collection, user, input);
  });
  internal.post<ItemParams>(`${APP}/data/:collection`, PROXY_WITH_BODY, async (request, reply) => {
    const { data } = saveRecordSchema.parse(request.body);
    const { app, user } = await enter(request);
    const record = await appData.add(app, request.params.collection, user, data);
    reply.code(201);
    return record;
  });
  internal.patch<ItemParams>(`${APP}/data/:collection/:id`, PROXY_WITH_BODY, async (request) => {
    const { data } = saveRecordSchema.parse(request.body);
    const { app, user } = await enter(request);
    return appData.update(app, { ...itemOf(request.params), user }, data);
  });
  internal.delete<ItemParams>(`${APP}/data/:collection/:id`, PROXY, async (request, reply) => {
    const { app, user } = await enter(request);
    await appData.remove(app, { ...itemOf(request.params), user });
    return reply.code(204).send();
  });
}
