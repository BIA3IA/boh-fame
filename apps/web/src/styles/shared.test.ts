// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

describe("fogli di stile condivisi", () => {
  it("nessuna sottolineatura a riposo: solo sotto il puntatore o con la tastiera (docs/design.md, «Link e pulsanti»)", () => {
    const src = new URL("../", import.meta.url);
    const atRest = readdirSync(src, { recursive: true, encoding: "utf8" })
      .filter((path) => path.endsWith(".css"))
      .flatMap((path) =>
        [...read(`../${path}`).replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)]
          .filter(([, , body]) => /text-decoration(-line)?:[^;]*underline/.test(body!))
          // Each selector of a list on its own; a comma inside `:is(…)` does not split it.
          .flatMap(([, selectors]) => selectors!.split(/,(?![^()]*\))/))
          .filter((selector) => !/:hover|:focus/.test(selector))
          .map((selector) => `${path}: ${selector.trim()}`),
      );
    expect(atRest).toEqual([]);
  });

  it("il `flex` di .field non ha specificità: ogni modulo può cambiarlo in qualunque ordine si carichi", () => {
    const css = read("../features/forms.module.css");
    expect(css).toMatch(/:where\(\.field\) \{\s*flex: 1 1 220px;\s*\}/);
    const plain = css.match(/^\.field \{([^}]*)\}/m)?.[1];
    expect(plain).toBeDefined();
    expect(plain).not.toContain("flex:");
  });

  it("lo stile che react-aria aggiungerebbe ai pulsanti è il nostro (la CSP rifiuta gli stili inline)", () => {
    const require = createRequire(import.meta.url);
    const fromComponents = createRequire(require.resolve("react-aria-components"));
    const usePress = readFileSync(join(dirname(fromComponents.resolve("react-aria/package.json")), "dist/private/interactions/usePress.mjs"), "utf8");
    // A new version of react-aria that changes the id, the attribute or the rule must fail here.
    expect(usePress).toContain("STYLE_ID = 'react-aria-pressable-style'");
    expect(usePress).toContain("PRESSABLE_ATTRIBUTE = 'data-react-aria-pressable'");
    expect(usePress).toContain("touch-action: pan-x pan-y pinch-zoom;");
    expect(read("../../index.html")).toContain('<meta id="react-aria-pressable-style" />');
    expect(read("./base.css")).toMatch(/\[data-react-aria-pressable\] \{\s*touch-action: pan-x pan-y pinch-zoom;/);
  });
});
