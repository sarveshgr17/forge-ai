import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  CreateBucketCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  S3Client,
} from "@aws-sdk/client-s3";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { RedisContainer, type StartedRedisContainer } from "@testcontainers/redis";
import { eq } from "drizzle-orm";
import Fastify, { type FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { Pool } from "pg";
import { GenericContainer, Wait, type StartedTestContainer } from "testcontainers";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { buildApp } from "../src/app.js";
import { createDb, runMigrations } from "../src/db/index.js";
import { projectFiles, projectMembers, projects } from "../src/db/schema.js";

const BUCKET = "projects";

function readComposeMinioImage(): string {
  const composePath = fileURLToPath(new URL("../../../infra/docker-compose.yml", import.meta.url));
  const raw = readFileSync(composePath, "utf8");
  const match = raw.match(/x-minio-image:\s*&minio-image\s+(\S+)/);
  if (!match?.[1]) {
    throw new Error("Could not find x-minio-image anchor in infra/docker-compose.yml");
  }
  return match[1];
}

interface StubUser {
  id: number;
  email: string;
  name: string;
  planCode: "FREE" | "PRO";
  dailyTokenLimit: number;
  maxProjects: number;
}

describe("workspace Phase 2 (PRJ-1..PRJ-5, FILE-1..FILE-5)", () => {
  let pgContainer: StartedPostgreSqlContainer;
  let redisContainer: StartedRedisContainer;
  let minioContainer: StartedTestContainer;
  let pool: Pool;
  let redis: Redis;
  let s3: S3Client;
  let accountStub: FastifyInstance;
  let accountUrl: string;

  const users = new Map<number, StubUser>();
  let planFetchCount = 0;

  function seedDefaultUsers() {
    users.clear();
    planFetchCount = 0;
    users.set(1, {
      id: 1,
      email: "owner@example.com",
      name: "Owner User",
      planCode: "FREE",
      dailyTokenLimit: 50_000,
      maxProjects: 3,
    });
    users.set(2, {
      id: 2,
      email: "editor@example.com",
      name: "Editor User",
      planCode: "FREE",
      dailyTokenLimit: 50_000,
      maxProjects: 3,
    });
    users.set(3, {
      id: 3,
      email: "viewer@example.com",
      name: "Viewer User",
      planCode: "FREE",
      dailyTokenLimit: 50_000,
      maxProjects: 3,
    });
    users.set(4, {
      id: 4,
      email: "outsider@example.com",
      name: "Outsider User",
      planCode: "FREE",
      dailyTokenLimit: 50_000,
      maxProjects: 3,
    });
  }

  beforeAll(async () => {
    const minioImage = readComposeMinioImage();
    const [pg, red, minio] = await Promise.all([
      new PostgreSqlContainer("postgres:16-alpine").start(),
      new RedisContainer("redis:7-alpine").start(),
      new GenericContainer(minioImage)
        .withCommand(["server", "/data"])
        .withEnvironment({
          MINIO_ROOT_USER: "minioadmin",
          MINIO_ROOT_PASSWORD: "minioadmin",
        })
        .withExposedPorts(9000)
        .withWaitStrategy(Wait.forHttp("/minio/health/live", 9000).forStatusCode(200))
        .start(),
    ]);

    pgContainer = pg;
    redisContainer = red;
    minioContainer = minio;

    pool = new Pool({ connectionString: pgContainer.getConnectionUri() });
    await runMigrations(pool);

    redis = new Redis(redisContainer.getConnectionUrl(), {
      maxRetriesPerRequest: 1,
    });

    s3 = new S3Client({
      endpoint: `http://${minioContainer.getHost()}:${minioContainer.getMappedPort(9000)}`,
      region: "us-east-1",
      forcePathStyle: true,
      credentials: {
        accessKeyId: "minioadmin",
        secretAccessKey: "minioadmin",
      },
    });
    await s3.send(new CreateBucketCommand({ Bucket: BUCKET }));

    accountStub = Fastify();
    accountStub.get<{ Params: { id: string } }>("/internal/users/:id/plan", async (req, reply) => {
      planFetchCount += 1;
      const user = users.get(Number(req.params.id));
      if (!user) {
        return reply.status(404).send({
          status: 404,
          error: "USER_NOT_FOUND",
          message: "User not found",
        });
      }
      return {
        planCode: user.planCode,
        dailyTokenLimit: user.dailyTokenLimit,
        maxProjects: user.maxProjects,
      };
    });
    accountStub.get<{ Querystring: { email?: string } }>(
      "/internal/users/lookup",
      async (req, reply) => {
        const email = (req.query.email ?? "").toLowerCase();
        const found = [...users.values()].find((u) => u.email === email);
        if (!found) {
          return reply.status(404).send({
            status: 404,
            error: "USER_NOT_FOUND",
            message: `User ${email} not found`,
          });
        }
        return { id: found.id, name: found.name, email: found.email };
      },
    );
    accountStub.get<{ Querystring: { ids?: string } }>("/internal/users", async (req, reply) => {
      const raw = req.query.ids ?? "";
      const parts = raw.split(",").filter(Boolean);
      if (parts.length === 0 || parts.length > 100 || parts.some((p) => !/^[1-9]\d*$/.test(p))) {
        return reply.status(400).send({
          status: 400,
          error: "VALIDATION_FAILED",
          message: "ids invalid",
        });
      }
      return parts.flatMap((part) => {
        const u = users.get(Number(part));
        return u ? [{ id: u.id, name: u.name, email: u.email }] : [];
      });
    });

    await accountStub.listen({ host: "127.0.0.1", port: 0 });
    const addr = accountStub.server.address();
    if (!addr || typeof addr === "string") {
      throw new Error("Expected numeric port for account stub");
    }
    accountUrl = `http://127.0.0.1:${addr.port}`;
  }, 120_000);

  afterAll(async () => {
    await accountStub?.close();
    s3?.destroy();
    await redis?.quit().catch(() => redis?.disconnect());
    await pool?.end();
    await Promise.all([
      pgContainer?.stop(),
      redisContainer?.stop(),
      minioContainer?.stop(),
    ]);
  }, 30_000);

  beforeEach(async () => {
    seedDefaultUsers();
    await pool.query("TRUNCATE TABLE project_files, project_members, projects RESTART IDENTITY CASCADE");
    await redis.flushall();
    const existing = await s3.send(new ListObjectsV2Command({ Bucket: BUCKET }));
    const keys = (existing.Contents ?? []).map((obj) => ({ Key: obj.Key! }));
    if (keys.length > 0) {
      await s3.send(new DeleteObjectsCommand({ Bucket: BUCKET, Delete: { Objects: keys } }));
    }
  });

  function makeApp(opts?: { now?: () => Date; s3Client?: S3Client }) {
    const db = createDb(pool);
    return buildApp({
      db,
      redis,
      s3: opts?.s3Client ?? s3,
      s3Bucket: BUCKET,
      accountUrl,
      now: opts?.now,
      logLevel: "silent",
      checkPostgres: async () => {
        await pool.query("SELECT 1");
        return true;
      },
      checkRedis: async () => (await redis.ping()) === "PONG",
      checkMinio: async () => true,
    });
  }

  test("PRJ-1 create project adds OWNER member, seeds template, and lists newest updatedAt first; get and patch work", async () => {
    let clock = new Date("2026-12-15T10:00:00.000Z");
    const app = makeApp({ now: () => clock });

    const p1Res = await app.inject({
      method: "POST",
      url: "/projects",
      headers: { "x-user-id": "1" },
      payload: { name: "First Project" },
    });
    expect(p1Res.statusCode).toBe(201);
    const p1 = p1Res.json();
    expect(p1).toMatchObject({
      name: "First Project",
      ownerId: 1,
      role: "OWNER",
    });

    clock = new Date("2026-12-15T10:01:00.000Z");
    const p2Res = await app.inject({
      method: "POST",
      url: "/projects",
      headers: { "x-user-id": "1" },
      payload: { name: "Second Project" },
    });
    expect(p2Res.statusCode).toBe(201);
    const p2 = p2Res.json();

    const list1 = await app.inject({
      method: "GET",
      url: "/projects",
      headers: { "x-user-id": "1" },
    });
    expect(list1.statusCode).toBe(200);
    expect(list1.json().map((p: { id: number; role: string }) => [p.id, p.role])).toEqual([
      [p2.id, "OWNER"],
      [p1.id, "OWNER"],
    ]);

    const getRes = await app.inject({
      method: "GET",
      url: `/projects/${p1.id}`,
      headers: { "x-user-id": "1" },
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.json().name).toBe("First Project");

    clock = new Date("2026-12-15T10:02:00.000Z");
    const patchRes = await app.inject({
      method: "PATCH",
      url: `/projects/${p1.id}`,
      headers: { "x-user-id": "1" },
      payload: { name: "Renamed First" },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().name).toBe("Renamed First");
    expect(patchRes.json().updatedAt).toBe("2026-12-15T10:02:00.000Z");

    const list2 = await app.inject({
      method: "GET",
      url: "/projects",
      headers: { "x-user-id": "1" },
    });
    expect(list2.json().map((p: { id: number }) => p.id)).toEqual([p1.id, p2.id]);
  });

  test("PRJ-1 template upload failure cleans up project rows and returns 502 UPSTREAM_UNAVAILABLE", async () => {
    const failingS3 = {
      send: vi.fn().mockRejectedValue(new Error("MinIO connection failed")),
    } as unknown as S3Client;
    const app = makeApp({ s3Client: failingS3 });

    const res = await app.inject({
      method: "POST",
      url: "/projects",
      headers: { "x-user-id": "1" },
      payload: { name: "Broken Project" },
    });
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toBe("UPSTREAM_UNAVAILABLE");

    const db = createDb(pool);
    expect(await db.select().from(projects)).toHaveLength(0);
    expect(await db.select().from(projectMembers)).toHaveLength(0);
    expect(await db.select().from(projectFiles)).toHaveLength(0);
  });

  test("PRJ-2 role matrix enforces VIEWER, EDITOR, OWNER, and non-member access across every project, member, and file route", async () => {
    const app = makeApp();
    const createRes = await app.inject({
      method: "POST",
      url: "/projects",
      headers: { "x-user-id": "1" },
      payload: { name: "Matrix Project" },
    });
    const projectId = createRes.json().id as number;

    await app.inject({
      method: "POST",
      url: `/projects/${projectId}/members`,
      headers: { "x-user-id": "1" },
      payload: { email: "editor@example.com", role: "EDITOR" },
    });
    await app.inject({
      method: "POST",
      url: `/projects/${projectId}/members`,
      headers: { "x-user-id": "1" },
      payload: { email: "viewer@example.com", role: "VIEWER" },
    });

    type RoleKey = "VIEWER" | "EDITOR" | "OWNER" | "NON_MEMBER";
    const userByRole: Record<RoleKey, string> = {
      VIEWER: "3",
      EDITOR: "2",
      OWNER: "1",
      NON_MEMBER: "4",
    };

    const cases: Array<{
      name: string;
      minRole: "VIEWER" | "EDITOR" | "OWNER";
      run: (userId: string) => Promise<{ statusCode: number; json: () => { error?: string } }>;
      expectedAllowedStatus: number;
    }> = [
      {
        name: "GET /projects/:id",
        minRole: "VIEWER",
        run: (u) => app.inject({ method: "GET", url: `/projects/${projectId}`, headers: { "x-user-id": u } }),
        expectedAllowedStatus: 200,
      },
      {
        name: "PATCH /projects/:id",
        minRole: "EDITOR",
        run: (u) =>
          app.inject({
            method: "PATCH",
            url: `/projects/${projectId}`,
            headers: { "x-user-id": u },
            payload: { name: "Updated Name" },
          }),
        expectedAllowedStatus: 200,
      },
      {
        name: "GET /projects/:id/members",
        minRole: "VIEWER",
        run: (u) =>
          app.inject({ method: "GET", url: `/projects/${projectId}/members`, headers: { "x-user-id": u } }),
        expectedAllowedStatus: 200,
      },
      {
        name: "POST /projects/:id/members",
        minRole: "OWNER",
        run: (u) =>
          app.inject({
            method: "POST",
            url: `/projects/${projectId}/members`,
            headers: { "x-user-id": u },
            payload: { email: "unknown@example.com", role: "VIEWER" },
          }),
        // OWNER reaches lookup -> 404 USER_NOT_FOUND (proving authorization passed)
        expectedAllowedStatus: 404,
      },
      {
        name: "PATCH /projects/:id/members/:userId",
        minRole: "OWNER",
        run: (u) =>
          app.inject({
            method: "PATCH",
            url: `/projects/${projectId}/members/9999`,
            headers: { "x-user-id": u },
            payload: { role: "EDITOR" },
          }),
        expectedAllowedStatus: 404,
      },
      {
        name: "DELETE /projects/:id/members/:userId",
        minRole: "OWNER",
        run: (u) =>
          app.inject({
            method: "DELETE",
            url: `/projects/${projectId}/members/9999`,
            headers: { "x-user-id": u },
          }),
        expectedAllowedStatus: 404,
      },
      {
        name: "GET /projects/:id/files",
        minRole: "VIEWER",
        run: (u) =>
          app.inject({ method: "GET", url: `/projects/${projectId}/files`, headers: { "x-user-id": u } }),
        expectedAllowedStatus: 200,
      },
      {
        name: "GET /projects/:id/files/content",
        minRole: "VIEWER",
        run: (u) =>
          app.inject({
            method: "GET",
            url: `/projects/${projectId}/files/content?path=src/App.tsx`,
            headers: { "x-user-id": u },
          }),
        expectedAllowedStatus: 200,
      },
      {
        name: "PUT /projects/:id/files/content",
        minRole: "EDITOR",
        run: (u) =>
          app.inject({
            method: "PUT",
            url: `/projects/${projectId}/files/content`,
            headers: { "x-user-id": u },
            payload: { path: "src/extra.ts", content: "export const x = 1;" },
          }),
        expectedAllowedStatus: 200,
      },
      {
        name: "DELETE /projects/:id/files/content",
        minRole: "EDITOR",
        run: (u) =>
          app.inject({
            method: "DELETE",
            url: `/projects/${projectId}/files/content?path=src/missing.ts`,
            headers: { "x-user-id": u },
          }),
        expectedAllowedStatus: 404,
      },
      {
        name: "DELETE /projects/:id",
        minRole: "OWNER",
        run: (u) =>
          app.inject({
            method: "DELETE",
            url: `/projects/${projectId}`,
            headers: { "x-user-id": u },
          }),
        expectedAllowedStatus: 204,
      },
    ];

    const rank = { VIEWER: 1, EDITOR: 2, OWNER: 3 };
    for (const c of cases) {
      for (const role of ["VIEWER", "EDITOR", "NON_MEMBER", "OWNER"] as const) {
        const res = await c.run(userByRole[role]);
        if (role === "NON_MEMBER") {
          expect(res.statusCode, `${c.name} as ${role}`).toBe(404);
          expect(res.json().error).toBe("PROJECT_NOT_FOUND");
        } else if (rank[role] < rank[c.minRole]) {
          expect(res.statusCode, `${c.name} as ${role}`).toBe(403);
          expect(res.json().error).toBe("FORBIDDEN");
        } else {
          expect(res.statusCode, `${c.name} as ${role}`).toBe(c.expectedAllowedStatus);
        }
      }
    }
  });

  test("PRJ-3 invite by email, member list with names and emails, change role, and remove member", async () => {
    const app = makeApp();
    const projectId = (
      await app.inject({
        method: "POST",
        url: "/projects",
        headers: { "x-user-id": "1" },
        payload: { name: "Collab App" },
      })
    ).json().id as number;

    const inviteRes = await app.inject({
      method: "POST",
      url: `/projects/${projectId}/members`,
      headers: { "x-user-id": "1" },
      payload: { email: "EDITOR@Example.COM", role: "VIEWER" },
    });
    expect(inviteRes.statusCode).toBe(201);
    expect(inviteRes.json()).toEqual({
      userId: 2,
      name: "Editor User",
      email: "editor@example.com",
      role: "VIEWER",
    });

    const listRes = await app.inject({
      method: "GET",
      url: `/projects/${projectId}/members`,
      headers: { "x-user-id": "2" },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json()).toEqual([
      { userId: 1, name: "Owner User", email: "owner@example.com", role: "OWNER" },
      { userId: 2, name: "Editor User", email: "editor@example.com", role: "VIEWER" },
    ]);

    const sharedList = await app.inject({
      method: "GET",
      url: "/projects",
      headers: { "x-user-id": "2" },
    });
    expect(sharedList.json()).toHaveLength(1);
    expect(sharedList.json()[0].role).toBe("VIEWER");

    const patchRes = await app.inject({
      method: "PATCH",
      url: `/projects/${projectId}/members/2`,
      headers: { "x-user-id": "1" },
      payload: { role: "EDITOR" },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json()).toEqual({
      userId: 2,
      name: "Editor User",
      email: "editor@example.com",
      role: "EDITOR",
    });

    const delRes = await app.inject({
      method: "DELETE",
      url: `/projects/${projectId}/members/2`,
      headers: { "x-user-id": "1" },
    });
    expect(delRes.statusCode).toBe(204);

    const afterList = await app.inject({
      method: "GET",
      url: `/projects/${projectId}/members`,
      headers: { "x-user-id": "1" },
    });
    expect(afterList.json()).toHaveLength(1);
  });

  test("PRJ-3 invite unknown email returns 404 USER_NOT_FOUND and existing member returns 409 ALREADY_MEMBER", async () => {
    const app = makeApp();
    const projectId = (
      await app.inject({
        method: "POST",
        url: "/projects",
        headers: { "x-user-id": "1" },
        payload: { name: "Invite Errors" },
      })
    ).json().id as number;

    const unknownRes = await app.inject({
      method: "POST",
      url: `/projects/${projectId}/members`,
      headers: { "x-user-id": "1" },
      payload: { email: "nobody@example.com", role: "VIEWER" },
    });
    expect(unknownRes.statusCode).toBe(404);
    expect(unknownRes.json().error).toBe("USER_NOT_FOUND");

    const alreadyOwnerRes = await app.inject({
      method: "POST",
      url: `/projects/${projectId}/members`,
      headers: { "x-user-id": "1" },
      payload: { email: "owner@example.com", role: "EDITOR" },
    });
    expect(alreadyOwnerRes.statusCode).toBe(409);
    expect(alreadyOwnerRes.json().error).toBe("ALREADY_MEMBER");
  });

  test("PRJ-3 cannot change or remove OWNER (409 CANNOT_CHANGE_OWNER) and missing member returns 404 USER_NOT_FOUND", async () => {
    const app = makeApp();
    const projectId = (
      await app.inject({
        method: "POST",
        url: "/projects",
        headers: { "x-user-id": "1" },
        payload: { name: "Owner Guard" },
      })
    ).json().id as number;

    const patchOwner = await app.inject({
      method: "PATCH",
      url: `/projects/${projectId}/members/1`,
      headers: { "x-user-id": "1" },
      payload: { role: "EDITOR" },
    });
    expect(patchOwner.statusCode).toBe(409);
    expect(patchOwner.json().error).toBe("CANNOT_CHANGE_OWNER");

    const delOwner = await app.inject({
      method: "DELETE",
      url: `/projects/${projectId}/members/1`,
      headers: { "x-user-id": "1" },
    });
    expect(delOwner.statusCode).toBe(409);
    expect(delOwner.json().error).toBe("CANNOT_CHANGE_OWNER");

    const patchMissing = await app.inject({
      method: "PATCH",
      url: `/projects/${projectId}/members/2`,
      headers: { "x-user-id": "1" },
      payload: { role: "VIEWER" },
    });
    expect(patchMissing.statusCode).toBe(404);
    expect(patchMissing.json().error).toBe("USER_NOT_FOUND");

    const delMissing = await app.inject({
      method: "DELETE",
      url: `/projects/${projectId}/members/2`,
      headers: { "x-user-id": "1" },
    });
    expect(delMissing.statusCode).toBe(404);
    expect(delMissing.json().error).toBe("USER_NOT_FOUND");
  });

  test("PRJ-4 refuses a 4th owned non-deleted project on FREE with 403 PROJECT_LIMIT_REACHED while ignoring shared and soft-deleted projects", async () => {
    const app = makeApp();

    // User 2 owns a project and shares it with User 1 (should not count against User 1's limit)
    const sharedByUser2 = await app.inject({
      method: "POST",
      url: "/projects",
      headers: { "x-user-id": "2" },
      payload: { name: "Shared To User 1" },
    });
    await app.inject({
      method: "POST",
      url: `/projects/${sharedByUser2.json().id}/members`,
      headers: { "x-user-id": "2" },
      payload: { email: "owner@example.com", role: "EDITOR" },
    });

    const createdIds: number[] = [];
    for (let i = 1; i <= 3; i++) {
      const res = await app.inject({
        method: "POST",
        url: "/projects",
        headers: { "x-user-id": "1" },
        payload: { name: `Project ${i}` },
      });
      expect(res.statusCode).toBe(201);
      createdIds.push(res.json().id);
    }

    // plan:{userId} Redis cache should have avoided repeated calls to account for user 1
    expect(planFetchCount).toBe(2); // once for user 2, once for user 1
    expect(await redis.get("plan:1")).not.toBeNull();

    const fourth = await app.inject({
      method: "POST",
      url: "/projects",
      headers: { "x-user-id": "1" },
      payload: { name: "Project 4" },
    });
    expect(fourth.statusCode).toBe(403);
    expect(fourth.json().error).toBe("PROJECT_LIMIT_REACHED");

    // Soft deleting one project frees a slot
    await app.inject({
      method: "DELETE",
      url: `/projects/${createdIds[0]}`,
      headers: { "x-user-id": "1" },
    });

    const afterDelete = await app.inject({
      method: "POST",
      url: "/projects",
      headers: { "x-user-id": "1" },
      payload: { name: "Replacement Project" },
    });
    expect(afterDelete.statusCode).toBe(201);
  });

  test("PRJ-5 soft delete hides project from every member list, returns 404 on routes, and keeps DB rows and MinIO objects", async () => {
    const app = makeApp();
    const projectId = (
      await app.inject({
        method: "POST",
        url: "/projects",
        headers: { "x-user-id": "1" },
        payload: { name: "To Delete" },
      })
    ).json().id as number;

    await app.inject({
      method: "POST",
      url: `/projects/${projectId}/members`,
      headers: { "x-user-id": "1" },
      payload: { email: "editor@example.com", role: "EDITOR" },
    });

    const delRes = await app.inject({
      method: "DELETE",
      url: `/projects/${projectId}`,
      headers: { "x-user-id": "1" },
    });
    expect(delRes.statusCode).toBe(204);

    for (const uid of ["1", "2"]) {
      const list = await app.inject({
        method: "GET",
        url: "/projects",
        headers: { "x-user-id": uid },
      });
      expect(list.json()).toEqual([]);

      const getOne = await app.inject({
        method: "GET",
        url: `/projects/${projectId}`,
        headers: { "x-user-id": uid },
      });
      expect(getOne.statusCode).toBe(404);
      expect(getOne.json().error).toBe("PROJECT_NOT_FOUND");
    }

    const db = createDb(pool);
    const [projectRow] = await db.select().from(projects).where(eq(projects.id, projectId));
    expect(projectRow?.deletedAt).not.toBeNull();
    const fileRows = await db
      .select()
      .from(projectFiles)
      .where(eq(projectFiles.projectId, projectId));
    expect(fileRows.length).toBeGreaterThan(0);

    const objects = await s3.send(
      new ListObjectsV2Command({ Bucket: BUCKET, Prefix: `${projectId}/` }),
    );
    expect((objects.Contents ?? []).length).toBe(fileRows.length);
  });

  test("FILE-1 GET /projects/:id/files returns TreeNode[] with directories first, files second, sorted by code-unit order, and no trailing slash on dir paths", async () => {
    const app = makeApp();
    const projectId = (
      await app.inject({
        method: "POST",
        url: "/projects",
        headers: { "x-user-id": "1" },
        payload: { name: "Tree Order" },
      })
    ).json().id as number;

    for (const path of ["Zebra.txt", "alpha.txt", "src/components/Button.tsx", "src/Zed.tsx"]) {
      const put = await app.inject({
        method: "PUT",
        url: `/projects/${projectId}/files/content`,
        headers: { "x-user-id": "1" },
        payload: { path, content: `// ${path}` },
      });
      expect(put.statusCode).toBe(200);
    }

    const res = await app.inject({
      method: "GET",
      url: `/projects/${projectId}/files`,
      headers: { "x-user-id": "1" },
    });
    expect(res.statusCode).toBe(200);
    const tree = res.json();

    // Top level: "src" directory first, then files sorted by plain code-unit order ("Zebra.txt" < "alpha.txt" < "index.html"...)
    expect(tree[0]).toMatchObject({ name: "src", path: "src", type: "dir" });
    const topNames = tree.map((n: { name: string }) => n.name);
    expect(topNames).toEqual([
      "src",
      "Zebra.txt",
      "alpha.txt",
      "index.html",
      "package.json",
      "postcss.config.js",
      "tailwind.config.js",
      "tsconfig.json",
      "vite.config.ts",
    ]);

    const srcNode = tree[0];
    expect(srcNode.children.map((n: { name: string; type: string }) => [n.name, n.type])).toEqual([
      ["components", "dir"],
      ["App.tsx", "file"],
      ["Zed.tsx", "file"],
      ["index.css", "file"],
      ["main.tsx", "file"],
    ]);
    expect(srcNode.children[0]).toEqual({
      name: "components",
      path: "src/components",
      type: "dir",
      children: [{ name: "Button.tsx", path: "src/components/Button.tsx", type: "file" }],
    });
  });

  test("FILE-2 write puts MinIO object with text/plain charset utf-8, upserts project_files, touches projects.updated_at, reads back, and delete removes both and touches updated_at", async () => {
    let clock = new Date("2026-12-15T12:00:00.000Z");
    const app = makeApp({ now: () => clock });

    const projectId = (
      await app.inject({
        method: "POST",
        url: "/projects",
        headers: { "x-user-id": "1" },
        payload: { name: "File CRUD" },
      })
    ).json().id as number;

    clock = new Date("2026-12-15T12:05:00.000Z");
    const writeRes = await app.inject({
      method: "PUT",
      url: `/projects/${projectId}/files/content`,
      headers: { "x-user-id": "1" },
      payload: { path: "src/hello.ts", content: "export const greeting = 'hi';" },
    });
    expect(writeRes.statusCode).toBe(200);
    expect(writeRes.json()).toEqual({
      path: "src/hello.ts",
      sizeBytes: 29,
      updatedAt: "2026-12-15T12:05:00.000Z",
    });

    const head = await s3.send(
      new HeadObjectCommand({ Bucket: BUCKET, Key: `${projectId}/src/hello.ts` }),
    );
    expect(head.ContentType).toBe("text/plain; charset=utf-8");

    const getRes = await app.inject({
      method: "GET",
      url: `/projects/${projectId}/files/content?path=src/hello.ts`,
      headers: { "x-user-id": "1" },
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.json()).toEqual({
      path: "src/hello.ts",
      content: "export const greeting = 'hi';",
    });

    const db = createDb(pool);
    const [afterWriteProject] = await db.select().from(projects).where(eq(projects.id, projectId));
    expect(afterWriteProject?.updatedAt.toISOString()).toBe("2026-12-15T12:05:00.000Z");

    clock = new Date("2026-12-15T12:10:00.000Z");
    const delRes = await app.inject({
      method: "DELETE",
      url: `/projects/${projectId}/files/content?path=src/hello.ts`,
      headers: { "x-user-id": "1" },
    });
    expect(delRes.statusCode).toBe(204);

    const [afterDeleteProject] = await db.select().from(projects).where(eq(projects.id, projectId));
    expect(afterDeleteProject?.updatedAt.toISOString()).toBe("2026-12-15T12:10:00.000Z");

    const readDeleted = await app.inject({
      method: "GET",
      url: `/projects/${projectId}/files/content?path=src/hello.ts`,
      headers: { "x-user-id": "1" },
    });
    expect(readDeleted.statusCode).toBe(404);
    expect(readDeleted.json().error).toBe("FILE_NOT_FOUND");

    await expect(
      s3.send(new HeadObjectCommand({ Bucket: BUCKET, Key: `${projectId}/src/hello.ts` })),
    ).rejects.toThrow();

    const delMissing = await app.inject({
      method: "DELETE",
      url: `/projects/${projectId}/files/content?path=src/hello.ts`,
      headers: { "x-user-id": "1" },
    });
    expect(delMissing.statusCode).toBe(404);
    expect(delMissing.json().error).toBe("FILE_NOT_FOUND");
  });

  test("FILE-3 enforces §6.6 path rules (400 INVALID_PATH), leading slash normalization, and 200 KB limit (413 FILE_TOO_LARGE)", async () => {
    const app = makeApp();
    const projectId = (
      await app.inject({
        method: "POST",
        url: "/projects",
        headers: { "x-user-id": "1" },
        payload: { name: "Path Rules" },
      })
    ).json().id as number;

    for (const bad of ["../x", "//etc/passwd", "a//b", "node_modules/x", ".env", ".env.local"]) {
      const res = await app.inject({
        method: "PUT",
        url: `/projects/${projectId}/files/content`,
        headers: { "x-user-id": "1" },
        payload: { path: bad, content: "x" },
      });
      expect(res.statusCode, `path ${bad}`).toBe(400);
      expect(res.json().error).toBe("INVALID_PATH");
    }

    const leadingSlash = await app.inject({
      method: "PUT",
      url: `/projects/${projectId}/files/content`,
      headers: { "x-user-id": "1" },
      payload: { path: "/src/App.tsx", content: "export default function App() { return null; }" },
    });
    expect(leadingSlash.statusCode).toBe(200);
    expect(leadingSlash.json().path).toBe("src/App.tsx");

    const ok200Kb = await app.inject({
      method: "PUT",
      url: `/projects/${projectId}/files/content`,
      headers: { "x-user-id": "1" },
      payload: { path: "src/exact200kb.txt", content: "a".repeat(204_800) },
    });
    expect(ok200Kb.statusCode).toBe(200);

    const tooLarge = await app.inject({
      method: "PUT",
      url: `/projects/${projectId}/files/content`,
      headers: { "x-user-id": "1" },
      payload: { path: "src/too-big.txt", content: "a".repeat(204_801) },
    });
    expect(tooLarge.statusCode).toBe(413);
    expect(tooLarge.json().error).toBe("FILE_TOO_LARGE");
  });

  test("FILE-4 creating a project seeds all starter template files into project_files and MinIO", async () => {
    const app = makeApp();
    const projectId = (
      await app.inject({
        method: "POST",
        url: "/projects",
        headers: { "x-user-id": "1" },
        payload: { name: "Template Check" },
      })
    ).json().id as number;

    const expectedPaths = [
      "index.html",
      "package.json",
      "postcss.config.js",
      "src/App.tsx",
      "src/index.css",
      "src/main.tsx",
      "tailwind.config.js",
      "tsconfig.json",
      "vite.config.ts",
    ];

    const treeRes = await app.inject({
      method: "GET",
      url: `/internal/projects/${projectId}/tree`,
    });
    expect(treeRes.statusCode).toBe(200);
    expect(treeRes.json()).toEqual({ paths: expectedPaths });

    const appTsx = await s3.send(
      new GetObjectCommand({ Bucket: BUCKET, Key: `${projectId}/src/App.tsx` }),
    );
    const appText = await appTsx.Body?.transformToString("utf8");
    expect(appText).toContain("Start building with Forge");
  });

  test("FILE-5 internal role, tree, get file, and PUT file routes work per §8.3", async () => {
    const app = makeApp();
    const projectId = (
      await app.inject({
        method: "POST",
        url: "/projects",
        headers: { "x-user-id": "1" },
        payload: { name: "Internal Routes" },
      })
    ).json().id as number;

    const ownerRole = await app.inject({
      method: "GET",
      url: `/internal/projects/${projectId}/role?userId=1`,
    });
    expect(ownerRole.statusCode).toBe(200);
    expect(ownerRole.json()).toEqual({ role: "OWNER" });

    const nonMemberRole = await app.inject({
      method: "GET",
      url: `/internal/projects/${projectId}/role?userId=4`,
    });
    expect(nonMemberRole.statusCode).toBe(200);
    expect(nonMemberRole.json()).toEqual({ role: null });

    const putRes = await app.inject({
      method: "PUT",
      url: `/internal/projects/${projectId}/file`,
      payload: {
        path: "src/NewComponent.tsx",
        content: "export const NewComponent = () => null;",
        userId: 1,
      },
    });
    expect(putRes.statusCode).toBe(200);
    expect(putRes.json()).toMatchObject({
      path: "src/NewComponent.tsx",
      sizeBytes: 39,
    });

    const treeRes = await app.inject({
      method: "GET",
      url: `/internal/projects/${projectId}/tree`,
    });
    expect(treeRes.statusCode).toBe(200);
    expect(treeRes.json().paths).toContain("src/NewComponent.tsx");

    const fileRes = await app.inject({
      method: "GET",
      url: `/internal/projects/${projectId}/file?path=src/NewComponent.tsx`,
    });
    expect(fileRes.statusCode).toBe(200);
    expect(fileRes.json()).toEqual({
      path: "src/NewComponent.tsx",
      content: "export const NewComponent = () => null;",
    });

    const missingFile = await app.inject({
      method: "GET",
      url: `/internal/projects/${projectId}/file?path=src/DoesNotExist.tsx`,
    });
    expect(missingFile.statusCode).toBe(404);
    expect(missingFile.json().error).toBe("FILE_NOT_FOUND");

    // Soft-deleted project returns role: null and 404 on internal tree/file/PUT
    await app.inject({
      method: "DELETE",
      url: `/projects/${projectId}`,
      headers: { "x-user-id": "1" },
    });
    const deletedRole = await app.inject({
      method: "GET",
      url: `/internal/projects/${projectId}/role?userId=1`,
    });
    expect(deletedRole.statusCode).toBe(200);
    expect(deletedRole.json()).toEqual({ role: null });

    const deletedTree = await app.inject({
      method: "GET",
      url: `/internal/projects/${projectId}/tree`,
    });
    expect(deletedTree.statusCode).toBe(404);
    expect(deletedTree.json().error).toBe("PROJECT_NOT_FOUND");
  });
});
