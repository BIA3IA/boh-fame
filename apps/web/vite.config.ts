import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// In development Vite proxies /api to the API server, so the browser sees one origin
// exactly like in production (spec §23.5). Never put secrets in VITE_* variables.
const apiTarget = process.env.API_PROXY_TARGET ?? "http://127.0.0.1:3000";

export default defineConfig({
  plugins: [react()],
  server: {
    port: Number(process.env.WEB_PORT ?? 5173),
    strictPort: true,
    proxy: { "/api": { target: apiTarget }, "/health": { target: apiTarget } },
  },
  build: { sourcemap: false, target: "es2022" },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test-setup.ts"],
    css: { modules: { classNameStrategy: "non-scoped" } },
  },
});
