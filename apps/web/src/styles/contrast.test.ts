// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// WCAG 2.x relative luminance and contrast ratio.
const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const ratio = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
};

const css = readFileSync(new URL("./tokens.css", import.meta.url), "utf8");
function themeBlock(selector: string): Record<string, string> {
  const start = css.indexOf(selector);
  const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start));
  return Object.fromEntries([...body.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})/gi)].map((m) => [m[1]!, m[2]!.toLowerCase()]));
}

const themes = { dark: themeBlock(":root {"), light: themeBlock(':root[data-theme="light"]') };

// Text pairs need 4.5:1 (AA normal text); focus and borders of controls need 3:1.
const PAIRS: [fg: string, bg: string, min: number][] = [
  ["text", "bg", 4.5],
  ["text", "surface", 4.5],
  ["text", "surface-raised", 4.5],
  ["text-muted", "bg", 4.5],
  ["text-muted", "surface", 4.5],
  ["text-muted", "surface-raised", 4.5],
  ["primary", "bg", 4.5],
  ["primary", "surface", 4.5],
  ["on-primary", "primary", 4.5],
  ["accent", "bg", 4.5],
  ["accent", "surface", 4.5],
  ["on-accent", "accent", 4.5],
  ["on-accent-fill", "accent-fill", 4.5],
  ["on-accent-fill", "lilac-fill", 4.5],
  ["success", "surface", 4.5],
  ["warning", "surface", 4.5],
  ["danger", "surface", 4.5],
  ["demo-text", "demo-bg", 4.5],
  ["on-brand", "brand", 4.5],
  ["on-brand-muted", "brand", 4.5],
  ["accent-fill", "brand", 4.5],
  // The logo is a graphic, so 3:1 (WCAG 1.4.11): its bubble on the page, the pan on the bubble.
  ["logo-bubble", "bg", 3],
  ["logo-bubble", "surface", 3],
  ["logo-ink", "logo-bubble", 3],
  ["focus", "bg", 3],
  ["focus", "surface", 3],
];

describe.each(Object.entries(themes))("%s theme contrast (spec §6.1)", (_name, t) => {
  it.each(PAIRS)("%s on %s", (fg, bg, min) => {
    expect(t[fg], `missing --${fg}`).toBeTruthy();
    expect(t[bg], `missing --${bg}`).toBeTruthy();
    expect(ratio(t[fg]!, t[bg]!)).toBeGreaterThanOrEqual(min);
  });
});
