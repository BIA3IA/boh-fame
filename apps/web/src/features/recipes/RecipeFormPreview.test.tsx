import type { IngredientResolution } from "@boh/contracts";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deferred, formRows, formRowTexts, json, renderUi, stubApi } from "../../test-utils.tsx";
import userEvent from "@testing-library/user-event";
import type { RecipeInput } from "@boh/contracts";
import { ApiError } from "../../lib/api.ts";
import { EMPTY, RecipeForm } from "./RecipeFormPage.tsx";
import { rowsFromText } from "./rows.ts";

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
  renderUi(<RecipeForm initial={{ ...EMPTY, title: "Prova", ingredients: rowsFromText(text) }} submitLabel="Salva" onSave={async () => ({ id: "x", slug: "x" })} />);
  return { held, calls: () => calls };
}

afterEach(() => vi.unstubAllGlobals());

describe("recipe form: «Letto come»", { timeout: 15_000 }, () => {
  it("says the name it read, recognised or not", async () => {
    renderForm("100 g di quinoa");
    await screen.findByText("Non riconosciuto", {}, { timeout: 5000 });
    expect(screen.getAllByRole("cell")[1]).toHaveTextContent(/^100 g\s*quinoa\s*Non riconosciuto/);
  });

  it("keeps the lines already read, and the ambiguity choice, while new lines are resolved", async () => {
    const { held, calls } = renderForm("200 g di spaghetti\n200 ml di panna");
    const row = (name: string) => screen.getAllByRole("row").find((r) => within(r).queryByRole<HTMLTextAreaElement>("textbox")?.value.endsWith(name))!;
    await waitFor(() => expect(within(row("spaghetti")).getAllByRole("cell")[1]).not.toHaveTextContent("…"), { timeout: 5000 });
    await waitFor(() => expect(within(row("panna")).getAllByText("Ambiguo: scegli…").length).toBeGreaterThan(0), { timeout: 5000 });

    fireEvent.change(formRows("Ingredienti")[1]!, { target: { value: "200 ml di panna\n2 uova" } });
    await waitFor(() => expect(calls()).toBe(2), { timeout: 3000 });

    // Waiting for the answer: only the new line says «…»; the others and the select stay.
    expect(screen.getAllByText("…")).toHaveLength(1);
    expect(within(row("uova")).getByText("…")).toBeInTheDocument();
    expect(within(row("spaghetti")).getAllByRole("cell")[1]).toHaveTextContent("spaghetti");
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

describe("recipe form: rows and times", { timeout: 15_000 }, () => {
  function open(ingredients = "", steps = "") {
    stubApi({ "POST /ingredients/resolve": () => json({ items: [] }) });
    const onSave = vi.fn(async (_: RecipeInput) => ({ id: "x", slug: "x" }));
    renderUi(<RecipeForm initial={{ ...EMPTY, title: "Prova", ingredients: rowsFromText(ingredients), steps: rowsFromText(steps) }} submitLabel="Salva" onSave={onSave} />);
    const saved = async () => {
      await userEvent.click(screen.getByRole("button", { name: "Salva" }));
      await waitFor(() => expect(onSave).toHaveBeenCalled());
      return onSave.mock.calls.at(-1)![0];
    };
    return { onSave, saved };
  }

  it("Enter opens the next row without sending the form, Backspace joins, an empty row does not pile up", async () => {
    const { onSave } = open();
    await userEvent.type(formRows("Ingredienti")[0]!, "2 uova{enter}{enter}sale{enter}");
    expect(formRowTexts("Ingredienti")).toEqual(["2 uova", "sale", ""]);
    expect(formRows("Ingredienti")[2]).toHaveFocus();
    await userEvent.keyboard("{Backspace}");
    expect(formRowTexts("Ingredienti")).toEqual(["2 uova", "sale"]);
    expect(formRows("Ingredienti")[1]).toHaveFocus();
    // With an empty row already below, Enter goes there.
    await userEvent.keyboard("{Enter}");
    await userEvent.click(formRows("Ingredienti")[1]!);
    await userEvent.keyboard("{Enter}");
    expect(formRowTexts("Ingredienti")).toEqual(["2 uova", "sale", ""]);
    expect(formRows("Ingredienti")[2]).toHaveFocus();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("pasted lines become numbered steps; sections take no number", async () => {
    const { saved } = open("2 uova");
    await userEvent.click(formRows("Procedimento")[0]!);
    await userEvent.paste("1. Sbattete le uova.\n\nPer la crema:\n2. Mescolate.");
    expect(formRowTexts("Procedimento")).toEqual(["Sbattete le uova.", "Per la crema:", "Mescolate."]);
    expect(screen.getByRole("textbox", { name: "Passaggio 2" })).toHaveValue("Mescolate.");
    expect((await saved()).steps).toMatchObject([
      { section: null, text: "Sbattete le uova." },
      { section: "Per la crema", text: "Mescolate." },
    ]);
  });

  it("moves and removes rows keeping the focus, and puts a removed row back", async () => {
    open("2 uova\nsale\npepe");
    await userEvent.click(screen.getByRole("button", { name: "Sposta giù riga 1 degli ingredienti" }));
    expect(formRowTexts("Ingredienti")).toEqual(["sale", "2 uova", "pepe"]);
    expect(screen.getByRole("button", { name: "Sposta giù riga 2 degli ingredienti" })).toHaveFocus();
    await userEvent.click(formRows("Ingredienti")[2]!);
    await userEvent.keyboard("{Alt>}{ArrowUp}{/Alt}");
    expect(formRowTexts("Ingredienti")).toEqual(["sale", "pepe", "2 uova"]);
    expect(formRows("Ingredienti")[1]).toHaveFocus();

    await userEvent.click(screen.getByRole("button", { name: "Elimina riga 3 degli ingredienti" }));
    expect(formRowTexts("Ingredienti")).toEqual(["sale", "pepe"]);
    expect(formRows("Ingredienti")[1]).toHaveFocus();
    await userEvent.click(screen.getByRole("button", { name: "Ripristina la riga eliminata" }));
    expect(formRowTexts("Ingredienti")).toEqual(["sale", "pepe", "2 uova"]);
    expect(formRows("Ingredienti")[2]).toHaveFocus();
  });

  it("on a touch screen a removal doesn't open the keyboard: the focus stays on a button of the row", async () => {
    vi.stubGlobal("matchMedia", (media: string) => ({ matches: media === "(pointer: coarse)", media, addEventListener: () => {}, removeEventListener: () => {} }));
    try {
      open("2 uova\nsale\npepe");
      fireEvent.click(screen.getByRole("button", { name: "Elimina riga 1 degli ingredienti" }));
      expect(screen.getByRole("button", { name: "Sposta su riga 1 degli ingredienti" })).toHaveFocus();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("a double tap on the bin removes one row; an empty row removed keeps the written one restorable", async () => {
    const clock = vi.spyOn(performance, "now").mockReturnValue(10_000);
    try {
      open("2 uova\nsale\npepe");
      const bin = (n: number) => screen.getByRole("button", { name: `Elimina riga ${n} degli ingredienti` });
      fireEvent.click(bin(1));
      clock.mockReturnValue(10_200);
      fireEvent.click(bin(1));
      expect(formRowTexts("Ingredienti")).toEqual(["sale", "pepe"]);
      expect(screen.getByText("Eliminata: «2 uova»")).toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: "Aggiungi ingrediente" }));
      clock.mockReturnValue(11_000);
      fireEvent.click(bin(3));
      expect(formRowTexts("Ingredienti")).toEqual(["sale", "pepe"]);
      // A move is announced, not written next to «Ripristina».
      fireEvent.click(screen.getByRole("button", { name: "Sposta giù riga 1 degli ingredienti" }));
      expect(screen.getByText(/^Riga spostata/)).toHaveClass("visually-hidden");
      expect(screen.getByRole("button", { name: "Ripristina la riga eliminata" })).toHaveAccessibleDescription("Eliminata: «2 uova»");
      fireEvent.click(screen.getByRole("button", { name: "Ripristina la riga eliminata" }));
      expect(formRowTexts("Ingredienti")).toEqual(["pepe", "2 uova", "sale"]);
    } finally {
      clock.mockRestore();
    }
  });

  it("puts a removed row back in its place after a move and a paste", async () => {
    open("a\nb\nc\nd");
    await userEvent.click(screen.getByRole("button", { name: "Elimina riga 3 degli ingredienti" }));
    await userEvent.click(screen.getByRole("button", { name: "Sposta su riga 2 degli ingredienti" }));
    await userEvent.click(formRows("Ingredienti")[2]!);
    await userEvent.paste("\nx\ny");
    expect(formRowTexts("Ingredienti")).toEqual(["b", "a", "d", "x", "y"]);
    await userEvent.click(screen.getByRole("button", { name: "Ripristina la riga eliminata" }));
    expect(formRowTexts("Ingredienti")).toEqual(["b", "c", "a", "d", "x", "y"]);
  });

  it("server errors go to their row, past sections and empty rows, until it changes", async () => {
    stubApi({ "POST /ingredients/resolve": () => json({ items: [] }) });
    const errors = { "ingredients.1.name": ["Nome troppo lungo."], "recipe.steps.1.text": ["Passaggio troppo lungo."] };
    const onSave = async () => {
      throw new ApiError(422, "VALIDATION_FAILED", "Alcuni campi non sono validi.", errors);
    };
    const blank = { id: -1, text: "" };
    const ingredients = rowsFromText("2 uova\nPer il sugo:\nsale\npepe");
    ingredients.splice(1, 0, blank);
    renderUi(<RecipeForm initial={{ ...EMPTY, title: "Prova", ingredients, steps: rowsFromText("Uno.\nCrema:\nDue.") }} submitLabel="Salva" onSave={onSave} />);
    await userEvent.click(screen.getByRole("button", { name: "Salva" }));
    await waitFor(() => expect(formRows("Ingredienti")[3]).toHaveAttribute("aria-invalid", "true"));
    expect(formRows("Ingredienti")[3]).toHaveAccessibleDescription("Nome troppo lungo.");
    expect(formRows("Ingredienti").filter((r) => r.hasAttribute("aria-invalid"))).toHaveLength(1);
    expect(formRows("Procedimento")[2]).toHaveAccessibleDescription("Passaggio troppo lungo.");
    await userEvent.click(screen.getByRole("button", { name: "Sposta su riga 4 degli ingredienti" }));
    expect(formRows("Ingredienti")[2]).toHaveAccessibleDescription("Nome troppo lungo.");
    await userEvent.type(formRows("Ingredienti")[2]!, " fino");
    expect(formRows("Ingredienti")[2]).not.toHaveAttribute("aria-invalid");
  });

  it("times: a step changed after its time was taken: the label goes, the new time is offered", async () => {
    open("2 uova", "Cuocete per 20 minuti.");
    await userEvent.click(screen.getByRole("button", { name: "Usa 20 min per la cottura" }));
    fireEvent.change(formRows("Procedimento")[0]!, { target: { value: "Cuocete per 30 minuti." } });
    expect(screen.getByLabelText(/^Cottura/)).toHaveValue("20");
    expect(screen.queryByText("dai passaggi")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Usa 30 min per la cottura" }));
    expect(screen.getByLabelText(/^Cottura/)).toHaveValue("30");
    expect(screen.getByText("dai passaggi")).toBeInTheDocument();
  });

  it("times: proposed from the steps, taken with a tap, unknown until every phase is there", async () => {
    const { saved } = open("2 uova", "Cuocete per 20 minuti.\nLasciate riposare 1 ora.");
    await userEvent.click(screen.getByRole("checkbox", { name: /una dopo l'altra/ }));
    await userEvent.click(screen.getByRole("button", { name: "Usa 20 min per la cottura" }));
    expect(screen.getByLabelText(/^Cottura/)).toHaveValue("20");
    expect(screen.getByLabelText(/^Cottura/)).toHaveFocus();
    expect(screen.getByText("dai passaggi")).toBeInTheDocument();
    expect(screen.getByText(/mancano la preparazione e il riposo/)).toBeInTheDocument();
    // Nothing enters by itself: resting is only proposed, so it is saved unknown.
    expect((await saved()).times).toMatchObject({ prepMinutes: null, cookMinutes: 20, restMinutes: null, totalMinutes: null, totalIsDerived: false });
  });

  it("times: a total worked out says so, one written by hand wins; writing over a taken phase makes it yours", async () => {
    const { saved } = open("2 uova", "Cuocete per 20 minuti.");
    await userEvent.click(screen.getByRole("button", { name: "Usa 20 min per la cottura" }));
    await userEvent.type(screen.getByLabelText("Preparazione"), "10");
    await userEvent.type(screen.getByLabelText("Riposo"), "0");
    await userEvent.click(screen.getByRole("checkbox", { name: /una dopo l'altra/ }));
    expect(screen.getByText("Totale calcolato: 30 min.")).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/^Cottura/), "0");
    expect(screen.queryByText("dai passaggi")).toBeNull();
    await userEvent.type(screen.getByLabelText("Totale"), "45");
    expect(screen.getByText(/Totale scritto da te/)).toBeInTheDocument();
    expect((await saved()).times).toMatchObject({ prepMinutes: 10, cookMinutes: 200, restMinutes: 0, totalMinutes: 45, totalIsDerived: false });
  });
});
