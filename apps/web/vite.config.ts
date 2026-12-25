import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

/** The API is served from the web app's own origin, so that its cookie is first-party. */
export default defineConfig(({ mode }) => {
  // The same .env that Docker Compose and the API read. Nothing in it reaches the browser.
  const env = loadEnv(mode, "../..", ["WEB_", "API_"]);
  const server = {
    host: env.WEB_HOST ?? "localhost",
    port: Number(env.WEB_PORT ?? "5173"),
    strictPort: true, // on another port the API would refuse every write (WEB_ORIGIN)
    proxy: { "/api": env.API_URL ?? `http://127.0.0.1:${env.API_PORT ?? "3000"}` },
  };
  return {
    plugins: [react(), tailwindcss()],
    server,
    preview: server,
    build: { target: "es2023", chunkSizeWarningLimit: 5000 }, // Monaco, which loads on demand
  };
});
