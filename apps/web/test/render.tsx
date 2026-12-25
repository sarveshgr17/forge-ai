import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { randomUUID } from "node:crypto";
import { createMemoryRouter, RouterProvider } from "react-router";
import { onTestFinished } from "vitest";
import { Providers } from "../src/app/providers.tsx";
import { routes } from "../src/app/router.tsx";
import { createApi } from "../src/lib/api.ts";
import { createAuth } from "../src/lib/auth.ts";
import type { FakeProject, FakeServer } from "./server.ts";

/** The whole app, at a path, against a fake API. */
export function renderApp(server: FakeServer, path = "/") {
  const auth = createAuth({ fetch: server.fetch, name: randomUUID() });
  onTestFinished(() => { auth.close(); });
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <Providers auth={auth} api={createApi(auth, server.fetch)}>
      <RouterProvider router={router} />
    </Providers>,
  );
  return { user: userEvent.setup(), router, auth };
}

export const pathOf = ({ id }: FakeProject) => `/projects/${id}`;

/** Opens a project, and waits until its code is there. */
export async function openProject(server: FakeServer, project: FakeProject) {
  const app = renderApp(server, pathOf(project));
  await code();
  return app;
}

/** The stand-in for Monaco (test/setup.ts). */
export const code = () => screen.findByRole<HTMLTextAreaElement>("textbox", { name: /^Code of / });
export const button = (name: string | RegExp) => screen.getByRole("button", { name });
