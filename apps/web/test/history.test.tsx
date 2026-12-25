import { screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { button, code, openProject } from "./render.tsx";
import { FakeServer, failure } from "./server.ts";

async function start() {
  const server = new FakeServer();
  const project = server.addProject();
  const v1 = project.head;
  const v2 = project.commit("AI", { "src/App.tsx": "second", "src/added.ts": "x" });
  const { user } = await openProject(server, project);
  await user.click(button("History"));
  const dialog = await screen.findByRole("dialog", { name: "History" });
  await within(dialog).findByText("Version 1");
  const restore = (version: number) =>
    user.click(within(dialog).getByRole("button", { name: `Restore version ${String(version)}` }));
  return { server, project, user, dialog, restore, v1, v2 };
}

it("restores with one click, and updates the tree and the editor", async () => {
  const { server, dialog, restore, v1, v2 } = await start();
  // The head is what is there already.
  expect(within(dialog).queryByRole("button", { name: "Restore version 2" })).toBeNull();
  await restore(1);
  await within(dialog).findByText("Version 3");
  const [call] = server.callsTo("/restore");
  expect(call?.path).toContain(v1.id);
  expect(call?.body).toEqual({ baseSnapshotId: v2.id });

  // The rest of the page is hidden from assistive technology while the drawer is open.
  const editor = () => screen.getByRole("textbox", { name: "Code of src/App.tsx", hidden: true });
  await waitFor(() => { expect(editor()).toHaveProperty("value", "// Shop"); });
  expect(screen.queryByRole("button", { name: "src/added.ts", hidden: true })).toBeNull();
  expect(screen.getByRole("button", { name: "src/main.tsx", hidden: true })).toBeDefined();
});

it("a stale restore changes nothing, loads what is new, and can be repeated", async () => {
  const { project, dialog, restore } = await start();
  project.commit("MANUAL", { "src/App.tsx": "theirs" });
  await restore(1);
  expect((await within(dialog).findByRole("alert")).textContent).toMatch(/changed/);
  await within(dialog).findByText("Version 3"); // theirs
  expect(project.head.files["src/App.tsx"]).toBe("theirs");
  await restore(1);
  await within(dialog).findByText("Version 4");
  expect(within(dialog).queryByRole("alert")).toBeNull();
});

it("says so when a generation is under way", async () => {
  const { server, dialog, restore } = await start();
  for (const { id } of server.projects.flatMap(({ history }) => history)) {
    server.on.set(`POST /snapshots/${id}/restore`, () => failure("GENERATION_IN_PROGRESS"));
  }
  await restore(1);
  expect((await within(dialog).findByRole("alert")).textContent).toMatch(/AI is changing/);
});

it("an unsaved edit survives a restore, with a warning", async () => {
  const server = new FakeServer();
  const project = server.addProject();
  const v1 = project.head;
  project.commit("AI", { ...v1.files, "src/App.tsx": "second" });
  const { user } = await openProject(server, project);
  await user.type(await code(), " mine");
  await user.click(button("History"));
  await user.click(await screen.findByRole("button", { name: "Restore version 1" }));
  await screen.findByText("Version 3");
  await user.keyboard("{Escape}");
  expect((await screen.findByRole("alert")).textContent).toMatch(/changed/);
  expect(await code()).toHaveProperty("value", "second mine");
});
