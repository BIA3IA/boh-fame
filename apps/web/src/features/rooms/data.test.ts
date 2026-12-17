import { describe, expect, it } from "vitest";
import { expiryLabel, pollDelay, POLL_MS, tokenFrom } from "./data.ts";

const TOKEN = "AbCdEfGhIjKlMnOpQrStUvWxYz012345";

describe("room helpers", () => {
  it("reads an invite from a full link, a fragment or the bare code", () => {
    expect(tokenFrom(`https://example.test/invito#${TOKEN}`)).toBe(TOKEN);
    expect(tokenFrom(`#${TOKEN}`)).toBe(TOKEN);
    expect(tokenFrom(`  ${TOKEN} `)).toBe(TOKEN);
    expect(tokenFrom("ciao")).toBeNull();
    expect(tokenFrom(`https://example.test/invito?t=${TOKEN}`)).toBeNull();
  });

  it("polls every few seconds and backs off after errors, up to 30 s", () => {
    expect(pollDelay(0)).toBe(POLL_MS);
    expect(pollDelay(1)).toBe(POLL_MS * 2);
    expect(pollDelay(2)).toBe(POLL_MS * 4);
    expect(pollDelay(10)).toBe(30_000);
  });

  it("says how long the room still lives", () => {
    const now = Date.parse("2026-12-17T10:00:00Z");
    expect(expiryLabel("2026-12-20T10:00:00Z", now)).toBe("scade tra 3 giorni");
    expect(expiryLabel("2026-12-17T15:00:00Z", now)).toBe("scade tra 5 ore");
    expect(expiryLabel("2026-12-17T10:20:00Z", now)).toBe("scade tra 20 minuti");
    expect(expiryLabel("2026-12-17T09:00:00Z", now)).toBe("scaduta");
  });
});
