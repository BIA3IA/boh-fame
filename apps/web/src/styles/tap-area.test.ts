// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// jsdom has no layout: what makes these links and buttons as big as a finger is read from the CSS.
const css = readFileSync(new URL("../features/calendar/options.module.css", import.meta.url), "utf8");
const ruleOf = (from: string, name: string) => new RegExp(`^\\.${name} \\{([^}]*)\\}`, "m").exec(from)?.[1] ?? "";
const rule = (name: string) => ruleOf(css, name);

describe("tap area of a meal's options", () => {
  it("the title is as tall as a finger, and «Ritira» and «Togli» as wide", () => {
    // Without taking the room: the same spaces as an option without a link.
    expect(rule("optionLink")).toContain("position: relative;");
    expect(rule("optionLink::after")).toMatch(/position: absolute;[^]*height: max\(100%, var\(--tap\)\);/);
    expect(rule("optionAction")).toContain("min-width: var(--tap);");
    // The buttons below keep all of their own area.
    expect(rule("optionActions")).toMatch(/position: relative;\s*z-index: 1;/);
    // And pass under the panel's title and «Chiudi» when it scrolls.
    const panel = readFileSync(new URL("../features/calendar/calendar.module.css", import.meta.url), "utf8");
    expect(ruleOf(panel, "panelHeader")).toMatch(/position: sticky;[^]*z-index: 2;/);
    // Where the focus never stops, going back with Shift+Tab, nor half under the bottom edge.
    for (const scroller of ["sheet", "drawer"]) {
      expect(panel).toMatch(new RegExp(`^\\.${scroller} \\{[^}]*overflow-y: auto;[^}]*scroll-padding-top: var\\(--panel-header\\);\\s*scroll-padding-bottom: var\\(--panel-foot\\);`, "m"));
    }
  });
});

describe("tap area of a recipe's name in the history", () => {
  it("is as tall as a finger without moving what comes after the name", () => {
    const history = readFileSync(new URL("../features/history/history.module.css", import.meta.url), "utf8");
    expect(ruleOf(history, "link::after")).toContain("height: max(100%, var(--tap));");
    expect(ruleOf(history, "link")).not.toContain("min-height");
  });
});

describe("tap area of a menu's button", () => {
  it("is as wide and as tall as a finger, even with only a tick in it", () => {
    const menu = readFileSync(new URL("../components/ui/Menu.module.css", import.meta.url), "utf8");
    expect(ruleOf(menu, "choice")).toContain("min-width: var(--tap);");
    expect(ruleOf(menu, "choice")).toContain("min-height: var(--tap);");
  });
});
