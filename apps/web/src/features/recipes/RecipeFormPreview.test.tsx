import type { IngredientResolution } from "@boh/contracts";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deferred, json, renderUi, stubApi } from "../../test-utils.tsx";
import { EMPTY, RecipeForm } from "./RecipeFormPage.tsx";

const ref = (id: string, name: string) => ({ id: `${id}0000000-0000-4000-8000-000000000000`, name });
const RESOLVED: Record<string, IngredientResolution> = {
  spaghetti: { name: "spaghetti", status: "confirmed", ingredient: ref("1", "spaghetti"), candidates: [ref("1", "spaghetti")] },
  panna: { name: "panna", status: "unresolved", ingredient: null, candidates: [ref("2", "panna da cucina"), ref("3", "panna fresca")] },
  uova: { name: "uova", status: "confirmed", ingredient: ref("4", "uova"), candidates: [ref("4", "uova")] },
  quinoa: { name: "quinoa", status: "unresolved", ingredient: null, candidates: [] },
};

function renderForm(text: string) {
  const held = deferred<Response>();
  let calls = 0;
  stubApi({
    "POST /ingredients/resolve": (init) => {
      calls += 1;
      const { names } = JSON.parse(String(init?.body)) as { names: string[] };
      const answer = json({ items: names.map((n) => RESOLVED[n] ?? RESOLVED.quinoa!) });
      // The first answer comes at once; the next ones wait for the test.
      return calls === 1 ? answer : held.promise.then(() => answer);
    },
  });
  renderUi(<RecipeForm initial={{ ...EMPTY, title: "Prova", ingredientsText: text }} submitLabel="Salva" onSave={async () => ({ id: "x", slug: "x" })} />);
  return { held, calls: () => calls };
}

afterEach(() => vi.unstubAllGlobals());

describe("recipe form: «Come l'abbiamo letto»", { timeout: 15_000 }, () => {
  it("keeps the lines already read, and the ambiguity choice, while new lines are resolved", async () => {
    const { held, calls } = renderForm("200 g di spaghetti\n200 ml di panna");
    const row = (name: string) => screen.getAllByRole("row").find((r) => within(r).queryAllByRole("cell")[1]?.textContent?.startsWith(name))!;
    await waitFor(() => expect(within(row("spaghetti")).getAllByRole("cell")[2]).toHaveTextContent("spaghetti"), { timeout: 5000 });
    expect(within(row("panna")).getAllByText("Ambiguo: scegli…").length).toBeGreaterThan(0);

    fireEvent.change(screen.getByLabelText("Ingredienti, uno per riga"), { target: { value: "200 g di spaghetti\n200 ml di panna\n2 uova" } });
    await waitFor(() => expect(calls()).toBe(2), { timeout: 3000 });

    // Waiting for the answer: only the new line says «…»; the others and the select stay.
    expect(screen.getAllByText("…")).toHaveLength(1);
    expect(within(row("uova")).getByText("…")).toBeInTheDocument();
    expect(within(row("spaghetti")).getAllByRole("cell")[2]).toHaveTextContent("spaghetti");
    expect(within(row("panna")).getAllByText("Ambiguo: scegli…").length).toBeGreaterThan(0);
    await act(async () => held.resolve(json({})));
    await waitFor(() => expect(screen.queryByText("…")).toBeNull());
  });

  it("tells screen readers one short line, not the whole table", async () => {
    renderForm("200 g di spaghetti\n200 ml di panna\nquinoa q.b.");
    const status = await screen.findByText("3 righe lette, 2 da controllare", {}, { timeout: 5000 });
    expect(status).toHaveAttribute("role", "status");
    expect(screen.getByRole("table").closest("[aria-live]")).toBeNull();
  });
});
