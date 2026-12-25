import { screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { json, renderUi, stubApi } from "../../test-utils.tsx";
import { SettingsPage } from "./SettingsPage.tsx";

/** «I tuoi alimenti» in the settings: only for whoever has some, or it would lead to an empty page. */

const me = {
  principalId: "99999999-9999-4999-8999-999999999999",
  kind: "account",
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  account: { provider: "pocketid", email: null },
  preferences: { locale: "it-IT", theme: "system", version: 0 },
};
const food = { id: "00000000-0000-4000-8000-000000000001", name: "miglio arso" };

function render(foods: unknown[]) {
  const read = vi.fn(() => json({ foods, pairs: { total: 0, items: [] }, distinct: [] }));
  stubApi({ "GET /me": () => json(me), "GET /ingredients/own": read });
  renderUi(<SettingsPage />);
  return read;
}

afterEach(() => vi.unstubAllGlobals());

describe("«I tuoi alimenti» in the settings", () => {
  it("shows the way to whoever has added a food", async () => {
    render([food]);
    expect(await screen.findByRole("link", { name: "Apri i tuoi alimenti" })).toHaveAttribute("href", "/alimenti");
  });

  it("says nothing to whoever has none", async () => {
    const read = render([]);
    await waitFor(() => expect(read).toHaveBeenCalled());
    await screen.findByRole("heading", { level: 1 });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText("I tuoi alimenti")).toBeNull();
  });
});
