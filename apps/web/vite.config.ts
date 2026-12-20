import react from "@vitejs/plugin-react";
import type { ProxyOptions } from "vite";
import { defineConfig } from "vitest/config";

// In development Vite proxies /api to the API server, so the browser sees one origin
// exactly like in production (spec §23.5). Never put secrets in VITE_* variables.
const apiTarget = process.env.API_PROXY_TARGET ?? "http://127.0.0.1:3000";
// The dev server can be opened through another address (a preview proxy, "localhost" instead
// of 127.0.0.1): the API then refuses every POST because the Origin isn't APP_ORIGIN. When the
// browser itself says the request comes from this same page (Sec-Fetch-Site: same-origin),
// the proxy passes it on with APP_ORIGIN. Cross-site requests keep their Origin and are refused.
// The API's own default when APP_ORIGIN isn't set (apps/api/src/config.ts): localhost:5173.
const appOrigin = process.env.APP_ORIGIN ?? `http://localhost:${process.env.WEB_PORT ?? 5173}`;
const sameOriginAsApp: ProxyOptions = {
  target: apiTarget,
  configure: (proxy) => {
    proxy.on("proxyReq", (proxyReq, req) => {
      if (req.headers["sec-fetch-site"] === "same-origin" && req.headers.origin) proxyReq.setHeader("origin", appOrigin);
    });
  },
};

export default defineConfig({
  plugins: [react()],
  server: {
    port: Number(process.env.WEB_PORT ?? 5173),
    strictPort: true,
    proxy: { "/api": sameOriginAsApp, "/health": { target: apiTarget } },
  },
  build: { sourcemap: false, target: "es2022" },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test-setup.ts"],
    // Room for the 5 s waits of test-setup.ts on a busy machine.
    testTimeout: 20_000,
    css: { modules: { classNameStrategy: "non-scoped" } },
  },
});
