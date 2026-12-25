import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { createActor, createProject, errorCode, setRole } from "../helpers.ts";
import { chat, chatUrl, startWorkspace } from "./helpers.ts";
import { reply, scriptedModel } from "./model.ts";

it("a VIEWER gets 403, a non-member 404 and an EDITOR a reply", async () => {
  const model = scriptedModel(reply());
  const { app, project } = await startWorkspace(model);
  const [viewer, editor, outsider] = await Promise.all([
    createActor(app), createActor(app), createActor(app),
  ]);
  await setRole(app, project.id, viewer, "VIEWER");
  await setRole(app, project.id, editor, "EDITOR");

  const refused = await viewer.send("POST", chatUrl(project.id), { message: "Hi" });
  expect([refused.statusCode, errorCode(refused)]).toEqual([403, "FORBIDDEN"]);
  const hidden = await outsider.send("POST", chatUrl(project.id), { message: "Hi" });
  const absent = await outsider.send("POST", chatUrl(randomUUID()), { message: "Hi" });
  expect([hidden.statusCode, errorCode(hidden)]).toEqual([404, "NOT_FOUND"]);
  expect(hidden.body).toBe(absent.body);
  expect(model.doStreamCalls).toHaveLength(0);

  expect((await chat(editor, project.id)).at(0)?.event).toBe("message");
});

it("allows 10 requests a minute per user, across projects", async () => {
  const { app, ada, project } = await startWorkspace(scriptedModel(reply()));
  const other = await createProject(ada);
  for (let i = 1; i <= 10; i++) {
    const { id } = i % 2 ? project : other;
    const response = await ada.send("POST", chatUrl(id), { message: "Hi" });
    expect(response.statusCode, `request ${String(i)}`).toBe(200);
  }
  const eleventh = await ada.send("POST", chatUrl(project.id), { message: "Hi" });
  expect([eleventh.statusCode, errorCode(eleventh)]).toEqual([429, "RATE_LIMITED"]);
  expect(Number(eleventh.headers["retry-after"])).toBeGreaterThan(0);

  const bob = await createActor(app);
  await setRole(app, project.id, bob, "EDITOR");
  expect((await bob.send("POST", chatUrl(project.id), { message: "Hi" })).statusCode).toBe(200);
});
