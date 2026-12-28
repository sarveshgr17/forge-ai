import type { ChatEvent } from "@forge/shared";
import { act, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { expect, it } from "vitest";
import { nameFromPrompt } from "../src/features/projects/prompt.ts";
import { activityLine, button, renderApp } from "./render.tsx";
import { eventStream, FakeServer, failure } from "./server.ts";

const PROMPT = "Build a site for my bakery";

/** Answers the first message of a new project. */
function serverWithStream() {
  const server = new FakeServer();
  const stream = eventStream<ChatEvent>();
  server.on.set("POST /chat/stream", () => stream.response);
  return { server, stream };
}

it("builds what a visitor typed on the landing page, once they have signed up", async () => {
  const { server } = serverWithStream();
  server.isSignedIn = false;
  const { user, router } = renderApp(server, "/");
  await screen.findByRole("heading", { name: "Build something with Forge.ai" });
  await user.type(screen.getByRole("textbox", { name: "Describe what you want to build" }), `${PROMPT}{Enter}`);

  await screen.findByRole("heading", { name: "Create your account" });
  // A detour to the other form must not lose it.
  await user.click(screen.getByRole("link", { name: "Sign in" }));
  await user.click(await screen.findByRole("link", { name: "Create an account" }));
  await user.type(await screen.findByLabelText("Name"), "Ada");
  await user.type(screen.getByLabelText("Email"), "ada@example.com");
  await user.type(screen.getByLabelText("Password"), "correct horse{Enter}");

  await screen.findByRole("heading", { name: PROMPT });
  await waitFor(() => { expect(server.callsTo("/chat/stream")).toHaveLength(1); });
  expect(server.callsTo("/chat/stream")[0]?.body).toEqual({ message: PROMPT });
  expect(server.callsTo("POST /api/projects").map(({ body }) => body)).toEqual([{ name: PROMPT }]);
  // A reload must not send it again.
  expect(router.state.location.state).toBeNull();
});

it("creates one project and sends one message from the dashboard, also in strict mode", async () => {
  const { server } = serverWithStream();
  const { user } = renderApp(server, "/dashboard", StrictMode);
  await user.type(await screen.findByRole("textbox", { name: "Describe what you want to build" }), PROMPT);
  await user.click(button("Send"));
  await screen.findByRole("heading", { name: PROMPT });
  await screen.findByRole("button", { name: "Stop" });
  expect(server.projects).toHaveLength(1);
  expect(server.callsTo("/chat/stream")).toHaveLength(1);
  expect(server.callsTo("/chat/stream")[0]?.signal?.aborted).toBe(false);
});

it("gives the prompt back when the first message is refused", async () => {
  const server = new FakeServer();
  server.on.set("POST /chat/stream", () => failure("QUOTA_EXCEEDED", "No tokens left for today"));
  const { user } = renderApp(server);
  await user.type(await screen.findByRole("textbox", { name: "Describe what you want to build" }), `${PROMPT}{Enter}`);
  await screen.findByText("No tokens left for today");
  await waitFor(() => { expect(screen.getByRole("textbox", { name: "Message" })).toHaveProperty("value", PROMPT); });
});

it("keeps the prompt on the dashboard when the project cannot be created", async () => {
  const server = new FakeServer();
  server.on.set("POST /api/projects", () => failure("RATE_LIMITED", "Too many projects"));
  const { user } = renderApp(server);
  const field = await screen.findByRole("textbox", { name: "Describe what you want to build" });
  await user.type(field, `${PROMPT}{Enter}`);
  await screen.findByText("Too many projects");
  expect(field).toHaveProperty("value", PROMPT);
});

it("starts from a template", async () => {
  const { server } = serverWithStream();
  const { user } = renderApp(server, "/templates");
  await user.type(await screen.findByRole("searchbox", { name: "Search templates" }), "portfolio");
  const [card] = within(screen.getByRole("main")).getAllByRole("button", { name: /portfolio/i });
  if (!card) throw new Error("No such template");
  await user.click(card);
  await user.click(await screen.findByRole("button", { name: "Use this template" }));
  await screen.findByRole("button", { name: "Stop" });
  expect(server.projects).toHaveLength(1);
});

it("names a project after the first words of its prompt", () => {
  expect(nameFromPrompt("  Build\na\tshop ")).toBe("Build a shop");
  const long = nameFromPrompt("Build a website for a small bakery that sells sourdough bread");
  expect(long).toBe("Build a website for a small bakery that…");
  const emoji = nameFromPrompt("🥐".repeat(60));
  expect(emoji).toBe(`${"🥐".repeat(40)}…`);
});

it("finds projects and actions with Ctrl+K", async () => {
  const server = new FakeServer();
  server.addProject("Bakery");
  const target = server.addProject("Bike shop");
  const { user, router } = renderApp(server);
  await screen.findAllByRole("link", { name: "Bike shop" });
  await user.keyboard("{Control>}k{/Control}");
  const palette = await screen.findByRole("dialog", { name: "Command menu" });
  await user.type(within(palette).getByRole("combobox"), "bike{Enter}");
  await screen.findByRole("heading", { name: "Bike shop" });
  expect(router.state.location.pathname).toBe(`/projects/${target.id}`);
});

it("pins, searches and filters projects", async () => {
  const server = new FakeServer();
  server.addProject("Bakery");
  server.addProject("Theirs", "EDITOR");
  const { user } = renderApp(server, "/projects");
  const page = within(await screen.findByRole("main"));
  await user.click(await page.findByRole("button", { name: "Actions for Bakery" }));
  await user.click(await screen.findByRole("menuitem", { name: "Pin" }));
  await screen.findByRole("heading", { name: "Pinned" });

  await user.click(page.getByRole("button", { name: /^Filter/ }));
  await user.click(await screen.findByRole("menuitemradio", { name: "Shared with me" }));
  expect(page.queryByRole("link", { name: "Bakery" })).toBeNull();
  await user.type(page.getByRole("searchbox", { name: "Search projects" }), "nothing");
  await page.findByText("No projects match");
});

it("changes the theme without storing it", async () => {
  const { user } = renderApp(new FakeServer(), "/settings");
  await user.click(await screen.findByRole("radio", { name: "Dark" }));
  expect(document.documentElement.classList.contains("dark")).toBe(true);
  expect([localStorage.length, sessionStorage.length, document.cookie]).toEqual([0, 0, ""]);
  await user.click(screen.getByRole("radio", { name: "Light" }));
  expect(document.documentElement.classList.contains("dark")).toBe(false);
});

it("opens a file of the running turn from the chat", async () => {
  const { server, stream } = serverWithStream();
  const project = server.addProject();
  const { user } = renderApp(server, `/projects/${project.id}`);
  await user.type(await screen.findByRole("textbox", { name: "Message" }), "Go{Enter}");
  act(() => { stream.push({ event: "file", data: { action: "write", path: "src/Cart.tsx", content: "cart" } }); });
  await user.click(await activityLine());
  await user.click(await screen.findByRole("button", { name: "Open src/Cart.tsx" }));
  expect(await screen.findByRole("textbox", { name: "Code of src/Cart.tsx" })).toHaveProperty("value", "cart");
});

it("formats replies, but never as HTML", async () => {
  const server = new FakeServer();
  const project = server.addProject();
  const reply = "**Done.** <img src=x>\n\n- one\n- `two`\n\n[bad](javascript:alert(1)) [good](https://example.com)\n\n```ts\nconst a = 1;";
  project.addTurn("Hello", reply);
  renderApp(server, `/projects/${project.id}`);
  expect((await screen.findByText("Done.")).tagName).toBe("STRONG");
  const chat = screen.getByRole("region", { name: "Chat" });
  expect(chat.querySelector("img")).toBeNull();
  expect(within(chat).getAllByRole("listitem")).toHaveLength(2);
  const links = [...chat.querySelectorAll(".chat-prose a")];
  expect(links.map((link) => link.getAttribute("href"))).toEqual(["https://example.com"]);
  expect(screen.getByText("const a = 1;").tagName).toBe("CODE");
});

it("has a page for addresses that do not exist", async () => {
  renderApp(new FakeServer(), "/nope");
  await screen.findByRole("heading", { name: "This page does not exist" });
});
