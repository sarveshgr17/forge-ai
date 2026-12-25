import { DomainError, type ProjectRole } from "@forge/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";

declare module "fastify" {
  interface FastifyContextConfig {
    /**
     * The least role that may use a project route. `null` means any signed-in user, and is
     * only for routes that do not name a project. Every route under /api/projects sets it.
     */
    projectRole?: ProjectRole | null;
  }
  interface FastifyInstance {
    /** Every route under /api/projects, for auditing. */
    projectRoutes: { method: string; url: string; role: ProjectRole | null }[];
  }
  interface FastifyRequest {
    /** Empty unless the route names a project. */
    projectId: string;
  }
}

const RANK: Readonly<Record<ProjectRole, number>> = { VIEWER: 0, EDITOR: 1, OWNER: 2 };

/** Whether a string from a URL can be an ID. Postgres raises an error for one that cannot. */
export function isId(value: unknown): value is string {
  return z.uuid().safeParse(value).success;
}

const notFound = () => new DomainError("NOT_FOUND", "Project not found");

/**
 * Makes every route under /api/projects check the caller. A route that does not declare who
 * may use it stops the API from starting, so forgetting is not possible.
 */
export function registerProjectAccess(app: FastifyInstance): void {
  app.decorate("projectRoutes", []);
  app.decorateRequest("projectId", "");

  async function authorize(request: FastifyRequest): Promise<void> {
    await app.authenticate(request);
    const required = request.routeOptions.config.projectRole;
    if (!required) return; // checked below: the route names no project

    const { projectId } = request.params as { projectId: string };
    if (!isId(projectId)) throw notFound();
    const membership = await app.prisma.projectMember.findUnique({
      where: { projectId_userId: { projectId, userId: request.userId } },
      select: { role: true },
    });
    // 404 rather than 403, so that outsiders cannot learn which projects exist.
    if (!membership) throw notFound();
    if (RANK[membership.role] < RANK[required]) {
      throw new DomainError("FORBIDDEN", "Your role in this project does not allow that");
    }
    request.projectId = projectId;
  }

  app.addHook("onRoute", (route) => {
    const { url } = route;
    if (!/^\/api\/projects(?:\/|$)/.test(url)) return;
    const role = route.config?.projectRole;
    const name = `${String(route.method)} ${url}`;
    if (role === undefined) throw new Error(`${name} must declare config.projectRole`);

    const isCollection = /^\/api\/projects\/?$/.test(url);
    if (role === null && !isCollection) {
      throw new Error(`${name} names a project, so config.projectRole cannot be null`);
    }
    if (role !== null && !/^\/api\/projects\/:projectId(?:\/|$)/.test(url)) {
      throw new Error(`${name} has a projectRole, so it must start with /api/projects/:projectId`);
    }

    for (const method of [route.method].flat()) app.projectRoutes.push({ method, url, role });
    // Fastify derives a HEAD route from each GET one, with this hook already in place.
    const hooks = [route.onRequest ?? []].flat();
    if (!hooks.includes(authorize)) route.onRequest = [authorize, ...hooks];
  });
}
