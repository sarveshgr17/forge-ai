import { screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { changesBetween } from "../src/features/workspace/VersionChanges.tsx";
import { button, code, openProject } from "./render.tsx";
import { FakeServer } from "./server.ts";

async function start() {
  const server = new FakeServer();
  const project = server.addProject();
  const { user } = await openProject(server, project);
  const choose = async (menu: string, item: string | RegExp) => {
    await user.click(button(menu));
    await user.click(await screen.findByRole("menuitem", { name: item }));
  };
  return { server, project, user, choose };
}

it("renames the open file and keeps it open", async () => {
  const { project, user, choose } = await start();
  await choose("Actions for src/App.tsx", "Rename");
  const field = await screen.findByRole("textbox", { name: "Path" });
  await user.clear(field);
  await user.type(field, "../x");
  await user.click(button("Rename"));
  expect(screen.getByRole("dialog").textContent).toMatch(/must not contain/);
  await user.clear(field);
  await user.type(field, "src/Home.tsx");
  await user.click(button("Rename"));
  await screen.findByRole("textbox", { name: "Code of src/Home.tsx" });
  expect(Object.keys(project.head.files).sort()).toEqual(["package.json", "src/Home.tsx", "src/main.tsx"]);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("asks before it deletes a file, and then opens another one", async () => {
  const { project, user, choose } = await start();
  await choose("Actions for src/App.tsx", "Delete");
  await user.click(await screen.findByRole("button", { name: "Delete file" }));
  await waitFor(() => { expect(screen.queryByRole("button", { name: "src/App.tsx" })).toBeNull(); });
  expect(project.head.files).not.toHaveProperty("src/App.tsx");
  expect(await code()).toBeDefined();
});

it("does not rename a file that has an unsaved edit", async () => {
  const { user } = await start();
  await user.type(await code(), "!");
  await user.click(button("Actions for src/App.tsx"));
  const item = await screen.findByRole("menuitem", { name: /save first/ });
  expect(item.getAttribute("aria-disabled")).toBe("true");
});

it("downloads the code under the name that the server gives", async () => {
  const { server, choose } = await start();
  const createObjectURL = vi.fn(() => "blob:x");
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() }));
  const names: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    names.push(this.download);
  });
  await choose("Actions for Shop", "Download code");
  await waitFor(() => { expect(names).toEqual(["shop.zip"]); });
  expect(server.callsTo("/download")).toHaveLength(1);
  vi.restoreAllMocks();
});

it("shows what a version changed, and what restoring it would change", async () => {
  const server = new FakeServer();
  const project = server.addProject();
  project.commit("AI", { "package.json": "{}", "src/App.tsx": "second", "src/new.ts": "x" });
  project.commit("MANUAL", { ...project.head.files, "src/App.tsx": "third" });
  const { user } = await openProject(server, project);
  await user.click(button("History"));
  await user.click(await screen.findByRole("button", { name: "Changes in version 2" }));
  const dialog = await screen.findByRole("dialog", { name: "Version 2" });
  const list = async () => {
    const rows = await within(dialog).findAllByRole("button", { expanded: false });
    return rows.map(({ textContent }) => textContent);
  };
  expect(await list()).toEqual(["src/App.tsxChanged"]);
  await user.click(within(dialog).getByRole("button", { name: /App.tsx/ }));
  await within(dialog).findByText("-third");
  expect(within(dialog).getByText("+second")).toBeDefined();

  await user.click(within(dialog).getByRole("button", { name: "What it changed" }));
  await waitFor(async () => {
    expect(await list()).toEqual(["src/App.tsxChanged", "src/main.tsxDeleted", "src/new.tsNew"]);
  });
});

it("compares files by their hashes", () => {
  const file = (path: string, sha256: string) => ({ path, sha256, sizeBytes: 1 });
  expect(changesBetween([file("a", "1"), file("b", "1")], [file("b", "1"), file("c", "1")]).map(({ path, kind }) => [path, kind]))
    .toEqual([["a", "deleted"], ["c", "added"]]);
});
