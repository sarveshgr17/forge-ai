import {
  addMemberSchema,
  changeMemberRoleSchema,
  createProjectSchema,
  DomainError,
  renameProjectSchema,
} from "@forge/shared";
import type { FastifyInstance } from "fastify";
import { isId } from "../../plugins/project-access.ts";
import { MEMBER_LOOKUP_RATE_LIMIT } from "../../plugins/rate-limit.ts";
import * as members from "./members.ts";
import * as service from "./service.ts";
import { loadStarterTemplate } from "./template.ts";

const PROJECTS = "/api/projects";
const PROJECT = `${PROJECTS}/:projectId`;
const MEMBER = `${PROJECT}/members/:userId`;

const SIGNED_IN = { config: { projectRole: null } } as const;
const VIEWER = { config: { projectRole: "VIEWER" } } as const;
const OWNER = { config: { projectRole: "OWNER" } } as const;

function memberId(userId: string): string {
  if (!isId(userId)) throw new DomainError("NOT_FOUND", "Member not found");
  return userId;
}

export async function registerProjectRoutes(app: FastifyInstance): Promise<void> {
  const { prisma } = app;
  const template = await loadStarterTemplate();

  app.get(PROJECTS, SIGNED_IN, (request) => service.listProjects(prisma, request.userId));

  app.post(PROJECTS, SIGNED_IN, async (request, reply) => {
    const input = createProjectSchema.parse(request.body);
    const project = await service.createProject(app, request.userId, input, template);
    reply.code(201);
    return project;
  });

  app.get(PROJECT, VIEWER, (request) =>
    service.getProject(prisma, request.projectId, request.userId),
  );

  app.patch(PROJECT, OWNER, (request) => {
    const input = renameProjectSchema.parse(request.body);
    return service.renameProject(prisma, request.projectId, request.userId, input);
  });

  app.delete(PROJECT, OWNER, async (request, reply) => {
    await service.deleteProject(prisma, request.projectId);
    return reply.code(204).send();
  });

  app.get(`${PROJECT}/members`, VIEWER, (request) =>
    members.listMembers(prisma, request.projectId),
  );

  app.post(
    `${PROJECT}/members`,
    { config: { ...OWNER.config, rateLimit: MEMBER_LOOKUP_RATE_LIMIT } },
    async (request, reply) => {
      const member = await members.addMember(prisma, request, addMemberSchema.parse(request.body));
      reply.code(201);
      return member;
    },
  );

  app.patch<{ Params: { userId: string } }>(MEMBER, OWNER, (request) => {
    const { role } = changeMemberRoleSchema.parse(request.body);
    return members.changeRole(prisma, request, memberId(request.params.userId), role);
  });

  app.delete<{ Params: { userId: string } }>(MEMBER, OWNER, async (request, reply) => {
    await members.removeMember(prisma, request, memberId(request.params.userId));
    return reply.code(204).send();
  });

  app.delete(`${PROJECT}/members/me`, VIEWER, async (request, reply) => {
    await members.leave(prisma, request);
    return reply.code(204).send();
  });
}
