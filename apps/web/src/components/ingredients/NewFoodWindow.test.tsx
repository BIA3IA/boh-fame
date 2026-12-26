import type { IngredientRef, IngredientResolution } from "@boh/contracts";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiError, type Handler, json, renderUi, stubApi } from "../../test-utils.tsx";
import { IngredientPicker } from "./IngredientPicker.tsx";
import { NewFoodWindow } from "./NewFoodWindow.tsx";

const ref = (n: number, name: string): IngredientRef => ({ id: `${n}0000000-0000-4000-8000-000000000000`, name });
const FARRO = ref(1, "farro");
const NUOVO = ref(9, "farro soffiato");
const answer = (over: Partial<IngredientResolution> = {}): IngredientResolution => ({ name: "farro soffiato", status: "unresolved", ingredient: null, candidates: [], ...over });

/** Adding a food never seen, over a form of the page as in the pantry. */
function setup(read: IngredientResolution | IngredientResolution[], handlers: Record<string, Handler> = {}) {
  const reads = Array.isArray(read) ? [...read] : [read];
  const sent: unknown[] = [];
  stubApi({
    "GET /ingredients/suggest": () => json({ items: [] }),
    "POST /ingredients/resolve": () => json({ items: [reads.length > 1 ? reads.shift() : reads[0]] }),
    "POST /ingredients/proposals": (init) => {
      sent.push(JSON.parse(String(init?.body)));
      return json({ ...NUOVO, status: "pending" }, 201);
    },
    ...handlers,
  });
  const pageSubmit = vi.fn();
  const picked = vi.fn();
  function Page() {
    const [value, setValue] = useState<IngredientRef | null>(null);
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          pageSubmit();
        }}
      >
        <IngredientPicker
          label="Cerca"
          value={value}
          canAdd
          onChange={(v) => {
            picked(v);
            setValue(v);
          }}
        />
      </form>
    );
  }
  renderUi(<Page />);
  return { sent, pageSubmit, picked };
}
async function openWindow() {
  await userEvent.type(screen.getByRole("combobox"), "farro soffiato");
  await userEvent.click(await screen.findByRole("button", { name: "Aggiungi «Farro soffiato»" }));
  return screen.getByRole("dialog", { name: "Aggiungi un alimento" });
}

afterEach(() => vi.unstubAllGlobals());

describe("adding a food nobody has", () => {
  it("adds it and picks it, without sending the form around it", async () => {
    const { sent, pageSubmit, picked } = setup(answer());
    const win = await openWindow();
    expect(within(win).getByLabelText("Nome")).toHaveValue("farro soffiato");
    await userEvent.click(within(win).getByRole("button", { name: "Aggiungi" }));
    await waitFor(() => expect(picked).toHaveBeenLastCalledWith(NUOVO));
    expect(sent).toEqual([{ name: "farro soffiato" }]);
    expect(pageSubmit).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(screen.getByRole("combobox")).toHaveFocus());
  });

  it("shows the similar ones first: one of them can be used, and nothing is added", async () => {
    const { sent, picked } = setup(answer({ candidates: [FARRO] }));
    const win = await openWindow();
    await userEvent.click(within(win).getByRole("button", { name: "Aggiungi" }));
    expect(await within(win).findByText("Forse c'è già")).toBeInTheDocument();
    expect(sent).toEqual([]);
    await userEvent.click(within(win).getByRole("button", { name: "Usa «Farro»" }));
    expect(picked).toHaveBeenLastCalledWith(FARRO);
    expect(sent).toEqual([]);
  });

  it("adds it anyway when asked twice, and looks again when the name changes", async () => {
    const { sent } = setup([answer({ status: "inferred", ingredient: FARRO }), answer({ candidates: [FARRO] })]);
    const win = await openWindow();
    await userEvent.click(within(win).getByRole("button", { name: "Aggiungi" }));
    await within(win).findByRole("button", { name: "Aggiungi lo stesso" });
    await userEvent.type(within(win).getByLabelText("Nome"), " dolce");
    expect(within(win).queryByText("Forse c'è già")).toBeNull();
    await userEvent.click(within(win).getByRole("button", { name: "Aggiungi" }));
    await userEvent.click(await within(win).findByRole("button", { name: "Aggiungi lo stesso" }));
    await waitFor(() => expect(sent).toEqual([{ name: "farro soffiato dolce" }]));
  });

  it("never adds a second one with the very same name", async () => {
    const mine = ref(3, "Farro soffiato");
    // Added meanwhile from another page.
    const { picked } = setup([answer(), answer({ status: "inferred", ingredient: mine })], {
      "POST /ingredients/proposals": () => apiError(409, "INGREDIENT_EXISTS", "Hai già proposto un ingrediente con questo nome."),
    });
    const win = await openWindow();
    await userEvent.click(within(win).getByRole("button", { name: "Aggiungi" }));
    expect(await within(win).findByText("C'è già")).toBeInTheDocument();
    expect(within(win).queryByRole("button", { name: /^Aggiungi/ })).toBeNull();
    await userEvent.click(within(win).getByRole("button", { name: "Usa «Farro soffiato»" }));
    expect(picked).toHaveBeenLastCalledWith(mine);
  });

  it("says what went wrong, and a name too short", async () => {
    setup(answer(), { "POST /ingredients/proposals": () => apiError(409, "LIMIT_REACHED", "Hai raggiunto il limite.") });
    const win = await openWindow();
    await userEvent.click(within(win).getByRole("button", { name: "Aggiungi" }));
    expect(await within(win).findByText("Hai raggiunto il limite.")).toBeInTheDocument();
    await userEvent.clear(within(win).getByLabelText("Nome"));
    await userEvent.click(within(win).getByRole("button", { name: "Aggiungi" }));
    expect(within(win).getByText("Scrivi almeno 2 lettere.")).toBeInTheDocument();
  });

  it("only names the similar ones where none can be used", async () => {
    stubApi({ "POST /ingredients/resolve": () => json({ items: [answer({ candidates: [FARRO] })] }) });
    renderUi(<NewFoodWindow onAdded={() => {}} onClose={() => {}} />);
    await userEvent.type(screen.getByLabelText("Nome"), "farro soffiato{Enter}");
    expect(await screen.findByText("Farro")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Usa/ })).toBeNull();
  });
});
