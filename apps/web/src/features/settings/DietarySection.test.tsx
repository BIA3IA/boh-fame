import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { json, renderUi, stubApi } from "../../test-utils.tsx";
import { DietarySection } from "./DietarySection.tsx";

const meta = { name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } };
const me = {
  principalId: "99999999-9999-4999-8999-999999999999",
  kind: "account",
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  account: { provider: "pocketid", email: null },
  preferences: { locale: "it-IT", theme: "system", version: 0 },
};

afterEach(() => vi.unstubAllGlobals());

describe("allergies in Settings", () => {
  it("«Salva» keeps focus once saved instead of becoming a disabled button", async () => {
    const user = userEvent.setup();
    stubApi({
      "GET /meta": () => json(meta),
      "GET /me": () => json(me),
      "GET /me/dietary": () => json({ allergens: [], avoidedIngredients: [] }),
      "PUT /me/dietary": (init) => json({ ...(JSON.parse(String(init?.body)) as object), avoidedIngredients: [] }),
    });
    renderUi(<DietarySection />);
    await user.click(await screen.findByRole("button", { name: "Latte e derivati" }, { timeout: 5000 }));
    const save = screen.getByRole("button", { name: "Salva" });
    await user.click(save);
    expect(await screen.findByText("Salvato.")).toBeInTheDocument();
    const after = screen.getByRole("button", { name: "Salva" });
    expect(after).toHaveAttribute("aria-disabled", "true");
    expect(after).not.toBeDisabled();
    expect(after).toHaveFocus();
  });
});
