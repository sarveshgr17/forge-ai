import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { describe, expect, it } from "vitest";
import {
  type Actor,
  createActor,
  createProject,
  errorCode,
  setRole,
  startApp,
  uniqueEmail,
} from "../helpers.ts";

async function start() {
  const app = await startApp();
  const [ada, bob] = await Promise.all([createActor(app), createActor(app)]);
  const { id } = await createProject(ada);
  return { app, ada, bob, id, url: `/api/projects/${id}/members` };
}

const rolesOf = async (app: FastifyInstance, projectId: string) => {
  const rows = await app.prisma.projectMember.findMany({ where: { projectId } });
  return Object.fromEntries(rows.map(({ userId, role }) => [userId, role]));
};

describe("members", () => {
  it("are added by email, listed, changed and removed", async () => {
    const { ada, bob, url } = await start();
    const added = await ada.send("POST", url, { email: ` ${bob.email.toUpperCase()}`, role: "VIEWER" });
    expect(added.statusCode).toBe(201);
    expect(added.json()).toEqual({ userId: bob.userId, email: bob.email, name: "Ada", role: "VIEWER" });

    const changed = await ada.send("PATCH", `${url}/${bob.userId}`, { role: "EDITOR" });
    expect(changed.json()).toMatchObject({ userId: bob.userId, role: "EDITOR" });
    const list = (await bob.send("GET", url)).json<{ userId: string; role: string }[]>();
    expect(list.map(({ userId, role }) => [userId, role])).toEqual([
      [ada.userId, "OWNER"],
      [bob.userId, "EDITOR"],
    ]);

    expect((await ada.send("DELETE", `${url}/${bob.userId}`)).statusCode).toBe(204);
    expect((await bob.send("GET", url)).statusCode).toBe(404);
  });

  it("cannot be added twice, even at once", async () => {
    const { ada, bob, url } = await start();
    const body = { email: bob.email, role: "VIEWER" };
    const responses = await Promise.all([ada.send("POST", url, body), ada.send("POST", url, body)]);
    expect(responses.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect(errorCode(await ada.send("POST", url, body))).toBe("ALREADY_MEMBER");
  });

  it("must have an account", async () => {
    const { ada, url } = await start();
    const response = await ada.send("POST", url, { email: uniqueEmail(), role: "VIEWER" });
    expect(response.statusCode).toBe(404);
  });

  it("are 404 when they are not in this project, or the ID is malformed", async () => {
    const { ada, bob, url } = await start();
    for (const id of [bob.userId, randomUUID(), "nope"]) {
      expect((await ada.send("PATCH", `${url}/${id}`, { role: "VIEWER" })).statusCode).toBe(404);
      expect((await ada.send("DELETE", `${url}/${id}`)).statusCode).toBe(404);
    }
  });

  it("can leave", async () => {
    const { app, ada, bob, id, url } = await start();
    await setRole(app, id, bob, "VIEWER");
    expect((await bob.send("DELETE", `${url}/me`)).statusCode).toBe(204);
    expect(await rolesOf(app, id)).toEqual({ [ada.userId]: "OWNER" });
  });

  it("are looked up at most 10 times a minute per user, because it reveals who has an account", async () => {
    const { ada, bob, url } = await start();
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) {
      const response = await ada.send("POST", url, { email: uniqueEmail(), role: "VIEWER" });
      statuses.push(response.statusCode);
    }
    expect(statuses).toEqual([...Array<number>(10).fill(404), 429]);
    const other = await createProject(bob);
    const response = await bob.send("POST", `/api/projects/${other.id}/members`, {
      email: ada.email,
      role: "VIEWER",
    });
    expect(response.statusCode).toBe(201);
  });
});

describe("the last owner", () => {
  it("cannot leave, be removed or be demoted", async () => {
    const { app, ada, bob, id, url } = await start();
    await setRole(app, id, bob, "EDITOR");
    for (const response of [
      await ada.send("DELETE", `${url}/me`),
      await ada.send("DELETE", `${url}/${ada.userId}`),
      await ada.send("PATCH", `${url}/${ada.userId}`, { role: "EDITOR" }),
    ]) {
      expect(response.statusCode).toBe(409);
      expect(errorCode(response)).toBe("LAST_OWNER");
    }
    expect((await ada.send("PATCH", `${url}/${ada.userId}`, { role: "OWNER" })).statusCode).toBe(200);
    expect(await rolesOf(app, id)).toEqual({ [ada.userId]: "OWNER", [bob.userId]: "EDITOR" });
  });

  it("can leave once there is another", async () => {
    const { app, ada, bob, id, url } = await start();
    await setRole(app, id, bob, "OWNER");
    expect((await ada.send("DELETE", `${url}/me`)).statusCode).toBe(204);
    expect(await rolesOf(app, id)).toEqual({ [bob.userId]: "OWNER" });
  });

  type Attempt = (actor: Actor, url: string) => ReturnType<Actor["send"]>;
  const leave: Attempt = (actor, url) => actor.send("DELETE", `${url}/me`);
  const stepDown: Attempt = (actor, url) =>
    actor.send("PATCH", `${url}/${actor.userId}`, { role: "VIEWER" });

  // Repeated, because one lucky interleaving would hide a missing lock.
  it.each([
    ["both leave", leave, leave],
    ["both step down", stepDown, stepDown],
    ["one leaves and one steps down", leave, stepDown],
  ])("survives when %s at once", async (_case, first, second) => {
    const { app, ada, bob } = await start();
    for (let round = 0; round < 8; round++) {
      const { id } = await createProject(ada);
      await setRole(app, id, bob, "OWNER");
      const url = `/api/projects/${id}/members`;
      const responses = await Promise.all([first(ada, url), second(bob, url)]);
      const refused = responses.filter((response) => response.statusCode === 409);
      expect(refused.map(errorCode)).toEqual(["LAST_OWNER"]);
      const owners = Object.values(await rolesOf(app, id)).filter((role) => role === "OWNER");
      expect(owners).toHaveLength(1);
    }
  });

  it("when two owners demote each other at once, only one request takes effect", async () => {
    const { app, ada, bob, ...rest } = await start();
    const carol = await createActor(app);
    for (let round = 0; round < 8; round++) {
      const { id } = round === 0 ? rest : await createProject(ada);
      // With a third owner, only the recheck of the caller's own role can refuse the second.
      await Promise.all([setRole(app, id, bob, "OWNER"), setRole(app, id, carol, "OWNER")]);
      const url = `/api/projects/${id}/members`;
      const responses = await Promise.all([
        ada.send("PATCH", `${url}/${bob.userId}`, { role: "VIEWER" }),
        bob.send("PATCH", `${url}/${ada.userId}`, { role: "VIEWER" }),
      ]);
      expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 403]);
    }
  });
});
