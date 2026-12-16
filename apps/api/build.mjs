// Bundles the API and the workspace packages (TypeScript sources) into one file.
// The API's own npm dependencies stay external (installed in the runtime image); anything
// else the workspace packages use (e.g. decimal.js) is bundled, since pnpm does not hoist it.
import { readFileSync } from "node:fs";
import { build } from "esbuild";

const deps = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")).dependencies ?? {};
const external = Object.keys(deps).filter((name) => !name.startsWith("@boh/"));

await build({
  entryPoints: [new URL("./src/server.ts", import.meta.url).pathname],
  outfile: new URL("./dist/server.js", import.meta.url).pathname,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node26",
  sourcemap: true,
  external: external.flatMap((n) => [n, `${n}/*`]),
  logLevel: "info",
});
