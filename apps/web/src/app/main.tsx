import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router";
import "../brand/tokens.css";
import { createApi } from "../lib/api.ts";
import { createAuth } from "../lib/auth.ts";
import { Providers } from "./providers.tsx";
import { routes } from "./router.tsx";

const root = document.getElementById("root");
if (!root) throw new Error("No #root");

const auth = createAuth();
createRoot(root).render(
  <StrictMode>
    <Providers auth={auth} api={createApi(auth)}>
      <RouterProvider router={createBrowserRouter(routes)} />
    </Providers>
  </StrictMode>,
);
