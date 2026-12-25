import { act, screen, waitFor } from "@testing-library/react";
import { expect, it, onTestFinished } from "vitest";
import { button, code, openProject } from "./render.tsx";
import { eventStream, FakeServer, failure } from "./server.ts";

async function start() {
  const server = new FakeServer();
  const project = server.addProject();
  const { user } = await openProject(server, project);
  const type = async (text: string) => { await user.type(await code(), text); };
  const save = () => user.click(button("Save"));
  return { server, project, user, type, save };
}

it("saves an edit on top of the head that it was made against", async () => {
  const { server, project, type, save } = await start();
  const base = project.head.id;
  expect(button("Save")).toHaveProperty("disabled", true);
  await type(" edited");
  await save();
  await waitFor(() => { expect(button("Save")).toHaveProperty("disabled", true); });
  expect(server.callsTo("PUT /api/projects/" + project.id + "/files")[0]?.body).toEqual({
    path: "src/App.tsx", content: "// Shop edited", baseSnapshotId: base,
  });
  expect(await code()).toHaveProperty("value", "// Shop edited");

  // The next one is based on the new head.
  await type("!");
  await save();
  await waitFor(() => { expect(project.head.files["src/App.tsx"]).toBe("// Shop edited!"); });
});

it.each(["Control", "Meta"])("%s+S saves, and does not open the browser's dialog", async (key) => {
  const { server, project, user, type } = await start();
  const handled: boolean[] = [];
  const listen = (event: KeyboardEvent) => { if (event.key === "s") handled.push(event.defaultPrevented); };
  window.addEventListener("keydown", listen);
  onTestFinished(() => { window.removeEventListener("keydown", listen); });
  const press = () => user.keyboard(`{${key}>}s{/${key}}`);
  await type("!");
  await press();
  await waitFor(() => { expect(project.head.files["src/App.tsx"]).toBe("// Shop!"); });
  await waitFor(() => { expect(screen.getByText("Version 2")).toBeDefined(); });
  await press(); // nothing to save
  expect(server.callsTo("/files").filter(({ method }) => method === "PUT")).toHaveLength(1);
  expect(handled).toEqual([true, true]);
});

it("a stale save keeps the text, and can load the latest version", async () => {
  const { project, user, type, save } = await start();
  await type(" mine");
  project.commit("MANUAL", { ...project.head.files, "src/App.tsx": "theirs" });
  await save();
  expect((await screen.findByRole("alert")).textContent).toMatch(/changed/);
  expect(await code()).toHaveProperty("value", "// Shop mine");
  expect(project.head.files["src/App.tsx"]).toBe("theirs");

  await user.click(button("Load latest version"));
  await waitFor(async () => { expect(await code()).toHaveProperty("value", "theirs"); });
  expect(screen.queryByRole("alert")).toBeNull();
});

it("a stale save can be repeated on top of the new head, which keeps other files' changes", async () => {
  const { project, user, type, save } = await start();
  await type(" mine");
  project.commit("MANUAL", { ...project.head.files, "src/main.tsx": "theirs" });
  await save();
  await screen.findByRole("alert");
  await user.click(button("Save my version"));
  await waitFor(() => { expect(screen.queryByRole("alert")).toBeNull(); });
  expect(project.head.files).toMatchObject({ "src/App.tsx": "// Shop mine", "src/main.tsx": "theirs" });
});

it("during somebody's generation the text is kept, and can be saved again later", async () => {
  const { server, project, user, type, save } = await start();
  await type(" mine");
  server.on.set("PUT /files", () => failure("GENERATION_IN_PROGRESS"));
  await save();
  expect((await screen.findByRole("alert")).textContent).toMatch(/AI is changing/);
  expect(await code()).toHaveProperty("value", "// Shop mine");
  server.on.delete("PUT /files");
  await user.click(button("Try again"));
  await waitFor(() => { expect(project.head.files["src/App.tsx"]).toBe("// Shop mine"); });
  await waitFor(() => { expect(screen.queryByRole("alert")).toBeNull(); });
});

it("is read-only during a generation, and warns if that changed the file being edited", async () => {
  const { server, project, user, type } = await start();
  await type(" mine");
  const stream = eventStream();
  server.on.set("POST /chat/stream", () => stream.response);
  await user.type(screen.getByRole("textbox", { name: "Message" }), "Go{Enter}");
  await waitFor(async () => { expect(await code()).toHaveProperty("readOnly", true); });
  act(() => {
    stream.push({ event: "file", data: { action: "write", path: "src/App.tsx", content: "by AI" } });
  });
  await waitFor(async () => { expect(await code()).toHaveProperty("value", "by AI"); });

  const { id: snapshotId, version } = project.commit("AI", { ...project.head.files, "src/App.tsx": "by AI" });
  act(() => {
    stream.push({ event: "snapshot", data: { snapshotId, version } });
    stream.end();
  });
  expect((await screen.findByRole("alert")).textContent).toMatch(/changed/);
  expect(await code()).toHaveProperty("value", "// Shop mine");
  await waitFor(async () => { expect(await code()).toHaveProperty("readOnly", false); });
});

it("text typed while a save is under way is not lost", async () => {
  const { server, project, type, save } = await start();
  const answer = Promise.withResolvers<Response>();
  server.on.set("PUT /files", () => answer.promise);
  await type(" one");
  await save();
  await type(" two");
  server.on.delete("PUT /files");
  answer.resolve(
    Response.json(project.commit("MANUAL", { ...project.head.files, "src/App.tsx": "// Shop one" })),
  );
  await waitFor(() => { expect(button("Save")).toHaveProperty("disabled", false); });
  expect(await code()).toHaveProperty("value", "// Shop one two");
  expect(screen.queryByRole("alert")).toBeNull();
  await save();
  await waitFor(() => { expect(project.head.files["src/App.tsx"]).toBe("// Shop one two"); });
});
