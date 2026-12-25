import { act, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { button, code, openProject, pathOf, renderApp } from "./render.tsx";
import { eventStream, FakeServer, failure } from "./server.ts";

it("opens a project with its files, code and conversation", async () => {
  const server = new FakeServer();
  const project = server.addProject("Shop");
  project.addTurn("Build a shop", "Here it is.");
  const { user } = await openProject(server, project);
  expect(await screen.findByText("Build a shop")).toBeDefined();
  expect(screen.getByText("Here it is.")).toBeDefined();
  expect(await code()).toHaveProperty("value", "// Shop");

  await user.click(button("src/main.tsx"));
  expect(await screen.findByRole("textbox", { name: "Code of src/main.tsx" })).toHaveProperty("value", "main");
});

it("switching projects resets every panel", async () => {
  const server = new FakeServer();
  const [a, b] = [server.addProject("Alpha"), server.addProject("Beta")];
  a.addTurn("Only in Alpha", "Yes.");
  a.head.files["only-in-alpha.ts"] = "alpha";
  server.hasPreview = true;
  const { user, router } = await openProject(server, a);
  await screen.findByText("Only in Alpha");

  await user.click(button("only-in-alpha.ts"));
  await user.type(await code(), "edited");
  await user.type(screen.getByRole("textbox", { name: "Message" }), "half a thought");
  await user.click(screen.getByRole("tab", { name: "Preview" }));
  const frame = await screen.findByTitle("Preview");
  const source = frame.getAttribute("src");

  await act(() => router.navigate(pathOf(b)));
  await user.click(await screen.findByRole("button", { name: "Discard and leave" }));
  await screen.findByRole("heading", { name: "Beta" });

  expect(await code()).toHaveProperty("value", "// Beta");
  expect(screen.queryByText("Only in Alpha")).toBeNull();
  expect(screen.queryByRole("button", { name: "only-in-alpha.ts" })).toBeNull();
  expect(screen.getByRole("textbox", { name: "Message" })).toHaveProperty("value", "");
  expect(screen.getByRole("tab", { name: "Code" }).getAttribute("aria-selected")).toBe("true");
  await user.click(screen.getByRole("tab", { name: "Preview" }));
  expect((await screen.findByTitle("Preview")).getAttribute("src")).not.toBe(source);
  await user.click(button("History"));
  const history = await screen.findByRole("dialog", { name: "History" });
  expect(await within(history).findAllByText(/^Version \d+$/)).toHaveLength(1);
});

it("switching projects stops the generation and shows none of it", async () => {
  const server = new FakeServer();
  const [a, b] = [server.addProject("Alpha"), server.addProject("Beta")];
  const stream = eventStream();
  server.on.set("POST /chat/stream", () => stream.response);
  const { user, router } = await openProject(server, a);
  await user.type(screen.getByRole("textbox", { name: "Message" }), "Go{Enter}");
  act(() => { stream.push({ event: "file", data: { action: "write", path: "new.ts", content: "x" } }); });
  await screen.findByRole("button", { name: "new.ts" });

  await act(() => router.navigate(pathOf(b)));
  await user.click(await screen.findByRole("button", { name: "Discard and leave" }));
  await screen.findByRole("heading", { name: "Beta" });
  expect(server.callsTo("/chat/stream")[0]?.signal?.aborted).toBe(true);
  expect(await code()).toHaveProperty("readOnly", false);
  expect(screen.queryByRole("button", { name: "new.ts" })).toBeNull();
});

it("staying keeps the edit", async () => {
  const server = new FakeServer();
  const [a, b] = [server.addProject("Alpha"), server.addProject("Beta")];
  const { user, router } = await openProject(server, a);
  await user.type(await code(), "!");
  await act(() => router.navigate(pathOf(b)));
  await user.click(await screen.findByRole("button", { name: "Stay" }));
  expect(await code()).toHaveProperty("value", "// Alpha!");
});

it("a VIEWER can read everything and change nothing", async () => {
  const server = new FakeServer();
  const project = server.addProject("Shop", "VIEWER");
  project.commit("MANUAL", project.head.files);
  project.addTurn("Hello", "Hi.");
  const { user } = await openProject(server, project);
  await screen.findByText("Hi.");
  expect(await code()).toHaveProperty("readOnly", true);
  for (const name of ["Save", "Send", "New file", "Rename project"]) {
    expect(screen.queryByRole("button", { name }), name).toBeNull();
  }
  expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();

  await user.click(screen.getByRole("tab", { name: "Preview" }));
  await screen.findByText(/no running preview/i);
  expect(screen.queryByRole("button", { name: "Run preview" })).toBeNull();

  await user.click(button("History"));
  const history = await screen.findByRole("dialog", { name: "History" });
  await within(history).findByText("Version 1");
  expect(within(history).queryByRole("button", { name: /Restore/ })).toBeNull();
});

it("says so when the project does not exist", async () => {
  const server = new FakeServer();
  renderApp(server, `/projects/${crypto.randomUUID()}`);
  await screen.findByText("Project not found");
});

it("creates a file, and refuses an unsafe path", async () => {
  const server = new FakeServer();
  const project = server.addProject();
  const { user } = await openProject(server, project);
  await user.click(button("New file"));
  const path = await screen.findByRole("textbox", { name: "Path" });
  await user.type(path, "../secret{Enter}");
  await screen.findByText(/must not contain/i);
  expect(server.callsTo("PUT /files")).toEqual([]);
  await user.clear(path);
  await user.type(path, "src/new.ts{Enter}");
  await screen.findByRole("textbox", { name: "Code of src/new.ts" });
  expect(project.head.files["src/new.ts"]).toBe("");
});

it("shows a failure to load, and tries again", async () => {
  const server = new FakeServer();
  const project = server.addProject();
  server.on.set("GET /files", () => failure("FORBIDDEN", "Not now"));
  const { user } = renderApp(server, pathOf(project));
  await screen.findByText("Not now");
  server.on.delete("GET /files");
  await user.click(button("Try again"));
  await waitFor(async () => { expect(await code()).toHaveProperty("value", "// Shop"); });
});
