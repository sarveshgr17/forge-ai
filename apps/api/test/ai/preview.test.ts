import { expect, it, vi } from "vitest";
import { uniqueContent } from "../helpers.ts";
import { chat, startWorkspace } from "./helpers.ts";
import { callTools, finish, reply, scriptedModel, text, write } from "./model.ts";

it("a turn that changed files is pushed to the preview, before the client hears of it", async () => {
  const workspace = await startWorkspace(scriptedModel(callTools([write("a.ts", uniqueContent())]), reply()));
  const { app, ada, project } = workspace;
  const push = vi.spyOn(app.sandboxes, "push");
  expect((await chat(ada, project.id)).at(-1)?.event).toBe("snapshot");
  expect(push).toHaveBeenCalledExactlyOnceWith(project.id);
});

it("a turn that changed nothing, or failed, is not", async () => {
  const workspace = await startWorkspace(
    scriptedModel(reply(), callTools([write("a.ts", "x")]), () => [...text("And"), finish("length")]),
  );
  const { app, ada, project } = workspace;
  const push = vi.spyOn(app.sandboxes, "push");
  await chat(ada, project.id);
  expect((await chat(ada, project.id)).at(-1)?.event).toBe("error");
  expect(push).not.toHaveBeenCalled();
});
