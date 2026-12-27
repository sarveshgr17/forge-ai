import { screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { button, pathOf, renderApp } from "./render.tsx";
import { ADA, BOB, FakeServer, failure } from "./server.ts";

it("signs in, and returns to the page that was asked for", async () => {
  const server = new FakeServer();
  server.isSignedIn = false;
  const { user, router } = renderApp(server, "/billing");
  await user.type(await screen.findByLabelText("Email"), "Ada@Example.com");
  await user.type(screen.getByLabelText("Password"), "correct horse{Enter}");
  await screen.findByRole("heading", { name: "Plan and usage" });
  expect(router.state.location.pathname).toBe("/billing");
  expect(server.callsTo("/login")[0]?.body).toEqual({ email: "ada@example.com", password: "correct horse" });
});

it("checks a sign-up before sending it, and shows what the server says", async () => {
  const server = new FakeServer();
  server.isSignedIn = false;
  const { user } = renderApp(server, "/signup");
  await user.type(await screen.findByLabelText("Name"), "Ada");
  await user.type(screen.getByLabelText("Email"), "ada@example.com");
  await user.type(screen.getByLabelText("Password"), "short{Enter}");
  await screen.findByText(/at least 10 characters/i);
  expect(server.callsTo("/signup")).toEqual([]);
  server.on.set("POST /api/auth/signup", () => failure("EMAIL_TAKEN", "That email is already registered"));
  await user.type(screen.getByLabelText("Password"), " but longer{Enter}");
  await screen.findByText("That email is already registered");
});

it("can try again when the server cannot be reached at first", async () => {
  const server = new FakeServer();
  server.on.set("POST /api/auth/refresh", () => { throw new TypeError("Failed to fetch"); });
  const { user } = renderApp(server);
  const retry = await screen.findByRole("button", { name: "Try again" });
  server.on.clear();
  await user.click(retry);
  await screen.findByRole("heading", { name: "Ready to build, Ada?" });
});

it("shows the server's reason when it refuses the first refresh for now", async () => {
  const server = new FakeServer();
  server.on.set("POST /api/auth/refresh", () => failure("RATE_LIMITED", "Too many requests. Try again in 1 minute."));
  renderApp(server);
  await screen.findByText("Too many requests. Try again in 1 minute.");
});

it("signs out", async () => {
  const server = new FakeServer();
  const { user } = renderApp(server);
  await user.click(await screen.findByRole("button", { name: "Account" }));
  await user.click(await screen.findByRole("menuitem", { name: "Sign out" }));
  await screen.findByRole("heading", { name: "Sign in" });
});

it("creates a project and opens it", async () => {
  const server = new FakeServer();
  const { user } = renderApp(server);
  await screen.findByText("No projects yet");
  await user.click(button("New project"));
  await user.type(await screen.findByLabelText("Name"), "  Bakery {Enter}");
  await screen.findByRole("heading", { name: "Bakery" });
  expect(server.callsTo("POST /api/projects")[0]?.body).toEqual({ name: "Bakery" });
});

it("an owner renames and deletes; others are not offered it", async () => {
  const server = new FakeServer();
  const mine = server.addProject("Mine");
  server.addProject("Theirs", "EDITOR");
  const { user } = renderApp(server);
  // The sidebar lists them as well.
  const page = within(await screen.findByRole("main"));
  await user.click(await page.findByRole("button", { name: "Actions for Theirs" }));
  await screen.findByRole("menuitem", { name: "Members" });
  expect(screen.queryByRole("menuitem", { name: "Rename" })).toBeNull();
  expect(screen.queryByRole("menuitem", { name: "Delete" })).toBeNull();
  await user.keyboard("{Escape}");

  await user.click(await page.findByRole("button", { name: "Actions for Mine" }));
  await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
  const name = await screen.findByLabelText("Name");
  await user.clear(name);
  await user.type(name, "Ours{Enter}");
  await page.findByRole("link", { name: "Ours" });
  expect(mine.name).toBe("Ours");

  await user.click(await page.findByRole("button", { name: "Actions for Ours" }));
  await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
  await user.click(await screen.findByRole("button", { name: "Delete project" }));
  await waitFor(() => { expect(screen.queryByRole("link", { name: "Ours" })).toBeNull(); });
  expect(server.projects).toHaveLength(1);
});

it("an owner adds, changes and removes members, and sees why the last owner cannot go", async () => {
  const server = new FakeServer();
  const project = server.addProject();
  const { user } = renderApp(server, pathOf(project));
  await user.click(await screen.findByRole("button", { name: "Members" }));
  const dialog = await screen.findByRole("dialog", { name: "Members" });
  await within(dialog).findByText("bob@example.com");

  server.on.set("POST /members", ({ body }) => {
    const { email, role } = body as { email: string; role: "VIEWER" };
    const member = { userId: crypto.randomUUID(), email, name: "Eve", role };
    project.members.push(member);
    return Response.json(member, { status: 201 });
  });
  await user.type(within(dialog).getByLabelText("Email"), "eve@example.com");
  await user.selectOptions(within(dialog).getByLabelText("Role"), "VIEWER");
  await user.click(within(dialog).getByRole("button", { name: "Add" }));
  await within(dialog).findByText("eve@example.com");

  server.on.set(`PATCH /members/${BOB.userId}`, ({ body }) => {
    const bob = project.members.find(({ userId }) => userId === BOB.userId);
    if (!bob) return failure("NOT_FOUND");
    Object.assign(bob, body);
    return Response.json(bob);
  });
  const role = within(dialog).getByLabelText("Role of Bob");
  await user.selectOptions(role, "VIEWER");
  await waitFor(() => { expect(role).toHaveProperty("value", "VIEWER"); });

  server.on.set(`DELETE /members/${BOB.userId}`, () => {
    project.members = project.members.filter(({ userId }) => userId !== BOB.userId);
    return new Response(null, { status: 204 });
  });
  await user.click(within(dialog).getByRole("button", { name: "Remove Bob" }));
  await waitFor(() => { expect(within(dialog).queryByText("bob@example.com")).toBeNull(); });

  server.on.set(`PATCH /members/${ADA.id}`, () => failure("LAST_OWNER", "A project needs at least one owner"));
  await user.selectOptions(within(dialog).getByLabelText("Role of Ada"), "EDITOR");
  await within(dialog).findByText("A project needs at least one owner");
  expect(within(dialog).getByLabelText("Role of Ada")).toHaveProperty("value", "OWNER");
});

it("other members see who is in the project, and can only leave", async () => {
  const server = new FakeServer();
  const project = server.addProject("Theirs", "VIEWER");
  const { user } = renderApp(server, pathOf(project));
  await user.click(await screen.findByRole("button", { name: "Members" }));
  const dialog = await screen.findByRole("dialog", { name: "Members" });
  await within(dialog).findByText("bob@example.com");
  expect(within(dialog).queryByRole("combobox")).toBeNull();
  expect(within(dialog).queryByRole("button", { name: /Remove|Add/ })).toBeNull();
  server.on.set("DELETE /members/me", () => {
    server.projects = [];
    return new Response(null, { status: 204 });
  });
  await user.click(within(dialog).getByRole("button", { name: "Leave project" }));
  await screen.findByText("No projects yet");
});
