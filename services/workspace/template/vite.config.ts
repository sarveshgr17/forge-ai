import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const hmrClientPort = Number(process.env.VITE_HMR_CLIENT_PORT ?? 80);

export default defineConfig({
  plugins: [react()],
  server: {
    host: true,
    port: 5173,
    strictPort: true,
    hmr: {
      clientPort: Number.isFinite(hmrClientPort) && hmrClientPort > 0 ? hmrClientPort : 80,
    },
  },
});
