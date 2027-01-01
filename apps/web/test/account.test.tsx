import { screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { button, openProject, renderApp } from "./render.tsx";
import { ADA, FakeServer, failure } from "./server.ts";

function start(path: string, isSignedIn = true) {
  const server = new FakeServer();
  server.isSignedIn = isSignedIn;
  return { server, ...renderApp(server, path) };
}

it("sends a link to somebody who forgot their password, without saying whether they have an account", async () => {
  const { server, user } = start("/login", false);
  await user.click(await screen.findByRole("link", { name: "Forgot password?" }));
  await user.type(await screen.findByLabelText("Email"), "nope");
  await user.click(button("Send link"));
  await screen.findByText("Enter a valid email address");
  await user.type(screen.getByLabelText("Email"), "@Example.com");
  await user.click(button("Send link"));
  await screen.findByText(/If there is an account/);
  expect(server.callsTo("/forgot-password")[0]?.body).toEqual({ email: "nope@example.com" });
});

it("sets a new password with the token of the link", async () => {
  const { server, user } = start("/reset-password#the-token", false);
  await user.type(await screen.findByLabelText("New password"), "short");
  await user.click(button("Change password"));
  await screen.findByText(/at least 10 characters/);
  await user.type(screen.getByLabelText("New password"), " but now longer");
  await user.click(button("Change password"));
  await screen.findByRole("heading", { name: "Password changed" });
  expect(server.callsTo("/reset-password")).toHaveLength(1);
  expect(server.callsTo("/reset-password")[0]?.body).toEqual({ token: "the-token", password: "short but now longer" });
});

it("asks for a confirmed address, and stops asking once the link was opened", async () => {
  const server = new FakeServer();
  server.user = { ...ADA, isEmailVerified: false };
  const { user, router } = renderApp(server);
  await screen.findByText(/Confirm your email address to use the AI, run previews, and publish/);
  await user.click(button("Send again"));
  await screen.findByRole("button", { name: "Sent" });
  await router.navigate("/verify-email#the-token");
  await screen.findByRole("heading", { name: "Email confirmed" });
  expect(server.callsTo("/verify-email").map(({ body }) => body)).toEqual([{ token: "the-token" }]);
  await user.click(screen.getByRole("link", { name: "Go to your projects" }));
  await screen.findByRole("navigation");
  expect(screen.queryByText(/Confirm your email address/)).toBeNull();
});

it("says so if a link no longer works", async () => {
  const server = new FakeServer();
  server.on.set("POST /api/auth/verify-email", () => failure("NOT_FOUND", "This link has expired"));
  renderApp(server, "/verify-email#old");
  await screen.findByText("This link has expired");
});

it("shows in the chat why the AI does not answer", async () => {
  const server = new FakeServer();
  server.user = { ...ADA, isEmailVerified: false };
  await openProject(server, server.addProject());
  const chat = screen.getByRole("region", { name: "Chat" });
  await within(chat).findByText(/Confirm your email address/);
});

it("changes the name everywhere", async () => {
  const { user } = start("/settings");
  const name = await screen.findByLabelText("Name");
  await user.clear(name);
  await user.type(name, "Ada Lovelace");
  await user.click(button("Save name"));
  await waitFor(() => { expect(screen.getAllByText("Ada Lovelace").length).toBeGreaterThan(0); });
});

it("changes the email address and the password only with the current password", async () => {
  const { server, user } = start("/settings");
  await user.type(await screen.findByLabelText("New email address"), "new@example.com");
  await user.click(button("Change email"));
  await screen.findByText("Enter your password");
  await user.type(screen.getByLabelText("Your password"), "old password");
  await user.click(button("Change email"));
  await screen.findByText(/We sent a link to new@example.com/);

  server.on.set("POST /api/auth/account/password", () => failure("FORBIDDEN", "Wrong password"));
  await user.type(screen.getByLabelText("Current password"), "wrong");
  await user.type(screen.getByLabelText("New password"), "a longer password");
  await user.click(button("Change password"));
  await screen.findByText("Wrong password");
  server.on.clear();
  await user.click(button("Change password"));
  await screen.findByText("Password changed");
  expect(screen.getByLabelText("New password")).toHaveProperty("value", "");
});

it("deletes the account after a warning and the password", async () => {
  const { server, user, router } = start("/settings");
  await user.click(await screen.findByRole("button", { name: /Delete account/ }));
  const dialog = await screen.findByRole("dialog");
  await within(dialog).findByText(/every project that only you own/);
  await user.click(within(dialog).getByRole("button", { name: "Delete my account" }));
  expect(server.callsTo("DELETE /api/auth/account")).toHaveLength(0);
  await user.type(within(dialog).getByLabelText("Your password"), "the password");
  await user.click(within(dialog).getByRole("button", { name: "Delete my account" }));
  await waitFor(() => { expect(router.state.location.pathname).toBe("/login"); });
});

it("keeps the theme and pins on the server", async () => {
  const server = new FakeServer();
  const project = server.addProject();
  server.preferences = { theme: "dark", pinned: [project.id] };
  const { user } = renderApp(server, "/settings");
  await waitFor(() => { expect(screen.getByRole("radio", { name: "Dark" })).toHaveProperty("checked", true); });
  expect(document.documentElement.classList.contains("dark")).toBe(true);
  await user.click(screen.getByRole("radio", { name: "Light" }));
  await waitFor(() => { expect(server.preferences).toEqual({ theme: "light", pinned: [project.id] }); }, { timeout: 3000 });
});

it("adds to what was saved, also if something changes before that has loaded", async () => {
  const server = new FakeServer();
  const [first, second] = [server.addProject("One"), server.addProject("Two")];
  server.preferences = { viewed: [first.id] };
  const { promise, resolve } = Promise.withResolvers<Response>();
  server.on.set("GET /api/auth/account/preferences", () => promise);
  await openProject(server, second);
  resolve(Response.json(server.preferences));
  await waitFor(() => { expect(server.preferences.viewed).toEqual([second.id, first.id]); }, { timeout: 3000 });
});
