import { screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { json, renderUi, stubApi } from "../../test-utils.tsx";
import { SettingsPage } from "./SettingsPage.tsx";

/** «I tuoi alimenti» in the settings: for every account, since the first food can be added there too. */

const me = {
  principalId: "99999999-9999-4999-8999-999999999999",
  kind: "account",
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  account: { provider: "pocketid", email: null },
  preferences: { locale: "it-IT", theme: "system", version: 0 },
};

afterEach(() => vi.unstubAllGlobals());

describe("«I tuoi alimenti» in the settings", () => {
  it("shows the way to an account, also before the first food", async () => {
    stubApi({ "GET /me": () => json(me) });
    renderUi(<SettingsPage />);
    expect(await screen.findByRole("link", { name: "Apri i tuoi alimenti" })).toHaveAttribute("href", "/alimenti");
  });

  it("says nothing to a guest", async () => {
    stubApi({ "GET /me": () => json({ ...me, kind: "guest", account: null }) });
    renderUi(<SettingsPage />);
    await screen.findByRole("heading", { level: 1 });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText("I tuoi alimenti")).toBeNull();
  });
});
