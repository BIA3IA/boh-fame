// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// jsdom has no layout: what makes these links and buttons as big as a finger is read from the CSS.
const css = readFileSync(new URL("../features/calendar/options.module.css", import.meta.url), "utf8");
const rule = (name: string) => new RegExp(`^\\.${name} \\{([^}]*)\\}`, "m").exec(css)?.[1] ?? "";

describe("tap area of a meal's options", () => {
  it("the title is as tall as a finger, and «Ritira» and «Togli» as wide", () => {
    expect(rule("optionLink")).toMatch(/display: inline-flex;[^]*min-height: var\(--tap\);/);
    expect(rule("optionAction")).toContain("min-width: var(--tap);");
  });
});
