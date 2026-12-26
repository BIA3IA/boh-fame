import type { IngredientResolution } from "@boh/contracts";
import { useState } from "react";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deferred, formRowMenu, formRows, formRowTexts, json, renderRoutes, renderUi, stubApi } from "../../test-utils.tsx";
import userEvent from "@testing-library/user-event";
import type { RecipeInput } from "@boh/contracts";
import { ApiError } from "../../lib/api.ts";
import { EMPTY } from "./formState.ts";
import { RecipeForm } from "./RecipeFormPage.tsx";
import { rowsFromText } from "./rows.ts";
import { Link } from "react-router";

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
// jsdom does not scroll.
Element.prototype.scrollIntoView = () => {};

describe("recipe form: what was read, next to each line", { timeout: 15_000 }, () => {
  const row = (name: string) => formRows("Ingredienti").find((r) => r.value.endsWith(name))!.closest("li")!;

  it("says nothing about a line read as written; what it doesn't know is fine as it is", async () => {
    renderForm("200 g di spaghetti\n100 g di quinoa");
    expect(await within(row("quinoa")).findByText("non riconosciuto")).toBeInTheDocument();
    // Nothing to look at: no tick, no words, nothing to go to.
    expect(row("spaghetti")).toHaveTextContent(/^200 g di spaghetti$|^$/);
    expect(row("spaghetti")).not.toHaveAttribute("data-check");
    expect(row("quinoa")).toHaveAttribute("data-check");
    expect(screen.queryByText(/✓/)).toBeNull();
    expect(screen.getByText(/«Non riconosciuto» va bene lo stesso/)).toBeInTheDocument();
    // Read as written: nothing to say about the amounts.
    expect(screen.queryByText(/^letto/)).toBeNull();
  });

  it("adds a food it doesn't know to one's own, only in a private recipe", async () => {
    const saved = vi.fn(async (_input: RecipeInput) => ({ id: "x", slug: "x" }));
    const handlers = {
      "POST /ingredients/resolve": () => json({ items: [RESOLVED.quinoa] }),
      "POST /ingredients/proposals": () => json({ ...ref("9", "quinoa") }, 201),
    };
    const form = (value: "private" | "public") => (
      <RecipeForm initial={{ ...EMPTY, title: "Prova", ingredients: rowsFromText("100 g di quinoa") }} submitLabel="Salva" onSave={saved} visibility={{ value, onChange: () => {} }} />
    );
    stubApi(handlers);
    const { unmount } = renderUi(form("public"));
    await within(row("quinoa")).findByText("non riconosciuto");
    expect(screen.queryByRole("button", { name: /agli alimenti/ })).toBeNull();
    unmount();

    renderUi(form("private"));
    await userEvent.click(await screen.findByRole("button", { name: "Aggiungi «Quinoa» agli alimenti" }));
    const win = screen.getByRole("dialog", { name: "Aggiungi un alimento" });
    expect(within(win).getByLabelText("Nome")).toHaveValue("quinoa");
    await userEvent.click(within(win).getByRole("button", { name: "Aggiungi" }));
    await waitFor(() => expect(within(row("quinoa")).queryByText("non riconosciuto")).toBeNull());
    // The button that opened the window is gone: the line's own choice has the focus.
    await waitFor(() => expect(within(row("quinoa")).getByRole("button", { name: "quinoa, cambia" })).toHaveFocus());
    // The window's form is not the recipe's: nothing was saved yet.
    expect(saved).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Salva" }));
    await waitFor(() => expect(saved.mock.calls[0]?.[0].ingredients[0]?.ingredientId).toBe(ref("9", "").id));
  });

  it("made public, the recipe no longer shows as chosen a food just added", async () => {
    stubApi({
      "POST /ingredients/resolve": () => json({ items: [RESOLVED.quinoa] }),
      "POST /ingredients/proposals": () => json({ ...ref("9", "quinoa") }, 201),
    });
    function Page() {
      const [value, onChange] = useState<"private" | "public">("private");
      return (
        <>
          <button onClick={() => onChange(value === "private" ? "public" : "private")}>cambia visibilità</button>
          <RecipeForm initial={{ ...EMPTY, title: "Prova", ingredients: rowsFromText("100 g di quinoa") }} submitLabel="Salva" onSave={async () => ({ id: "x", slug: "x" })} visibility={{ value, onChange }} />
        </>
      );
    }
    renderUi(<Page />);
    await userEvent.click(await screen.findByRole("button", { name: "Aggiungi «Quinoa» agli alimenti" }));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Aggiungi" }));
    await within(row("quinoa")).findByRole("button", { name: "quinoa, cambia" });
    await userEvent.click(screen.getByRole("button", { name: "cambia visibilità" }));
    expect(within(row("quinoa")).getByText("non riconosciuto")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "cambia visibilità" }));
    expect(within(row("quinoa")).getByRole("button", { name: "quinoa, cambia" })).toBeInTheDocument();
  });

  it("says which food it is when it is not plainly the written one", async () => {
    stubApi({ "POST /ingredients/resolve": () => json({ items: [{ name: "sale", status: "confirmed", ingredient: ref("5", "sale fino"), candidates: [ref("5", "sale fino")] }] }) });
    renderUi(<RecipeForm initial={{ ...EMPTY, title: "Prova", ingredients: rowsFromText("sale q.b.") }} submitLabel="Salva" onSave={async () => ({ id: "x", slug: "x" })} />);
    expect(await screen.findByText("letto come sale fino")).toBeInTheDocument();
  });

  it("an amount read differently from what is written stands out", async () => {
    renderForm("2 scatole di spaghetti (400 g)");
    expect(await screen.findByText("letto 800 g")).toBeInTheDocument();
  });

  it("asks which food when more than one fits, and lets you change your mind", async () => {
    renderForm("200 ml di panna");
    await userEvent.click(await screen.findByRole("button", { name: "Quale panna?" }));
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "panna fresca" }));
    const chosen = await screen.findByRole("button", { name: /panna fresca, cambia/ });
    await waitFor(() => expect(chosen).toHaveFocus());
    await userEvent.click(chosen);
    expect(await screen.findByRole("menuitemradio", { name: "panna fresca" })).toHaveAttribute("aria-checked", "true");
    await userEvent.click(screen.getByRole("menuitemradio", { name: "Nessuno di questi" }));
    expect(await within(row("panna")).findByText(/non riconosciuto/)).toBeInTheDocument();
  });

  it("keeps the lines already read, and the question, while new lines are resolved", async () => {
    const { held, calls } = renderForm("200 g di spaghetti\n200 ml di panna");
    await within(row("panna")).findByRole("button", { name: "Quale panna?" });

    fireEvent.change(formRows("Ingredienti")[1]!, { target: { value: "200 ml di panna\n2 uova" } });
    await waitFor(() => expect(calls()).toBe(2), { timeout: 3000 });

    // Waiting for the answer: the question stays, and the new line says nothing yet.
    expect(within(row("panna")).getByRole("button", { name: "Quale panna?" })).toBeInTheDocument();
    await act(async () => held.resolve(json({})));
    expect(within(row("panna")).getByRole("button", { name: "Quale panna?" })).toBeInTheDocument();
  });

  it("tells screen readers one short line, not every row", async () => {
    renderForm("200 g di spaghetti\n200 ml di panna\nquinoa q.b.");
    const status = await screen.findByText("3 righe lette, 2 da controllare", {}, { timeout: 5000 });
    expect(status).toHaveAttribute("role", "status");
    expect(formRows("Ingredienti")[0]!.closest("[aria-live], [role=status]")).toBeNull();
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
    // The empty row is always there: Backspace in it only goes back up.
    expect(formRowTexts("Ingredienti")).toEqual(["2 uova", "sale", ""]);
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
    expect(formRowTexts("Procedimento")).toEqual(["Sbattete le uova.", "Per la crema", "Mescolate.", ""]);
    expect(screen.getByRole("textbox", { name: "Passaggio 2" })).toHaveValue("Mescolate.");
    expect((await saved()).steps).toMatchObject([
      { section: null, text: "Sbattete le uova." },
      { section: "Per la crema", text: "Mescolate." },
    ]);
  });

  it("moves and removes rows keeping the focus, and puts a removed row back", async () => {
    open("2 uova\nsale\npepe");
    await formRowMenu("Ingredienti", 1, "Sposta giù");
    expect(formRowTexts("Ingredienti")).toEqual(["sale", "2 uova", "pepe", ""]);
    await waitFor(() => expect(screen.getByRole("button", { name: "Altro, riga 2 degli ingredienti" })).toHaveFocus());
    await userEvent.click(formRows("Ingredienti")[2]!);
    await userEvent.keyboard("{Alt>}{ArrowUp}{/Alt}");
    expect(formRowTexts("Ingredienti")).toEqual(["sale", "pepe", "2 uova", ""]);
    expect(formRows("Ingredienti")[1]).toHaveFocus();

    await formRowMenu("Ingredienti", 3, "Togli");
    expect(formRowTexts("Ingredienti")).toEqual(["sale", "pepe", ""]);
    await waitFor(() => expect(formRows("Ingredienti")[2]).toHaveFocus());
    await userEvent.click(screen.getByRole("button", { name: "Rimettila" }));
    expect(formRowTexts("Ingredienti")).toEqual(["sale", "pepe", "2 uova", ""]);
    expect(formRows("Ingredienti")[2]).toHaveFocus();
  });

  it("on a touch screen a removal doesn't open the keyboard: the focus stays on a button of the row", async () => {
    vi.stubGlobal("matchMedia", (media: string) => ({ matches: media === "(pointer: coarse)", media, addEventListener: () => {}, removeEventListener: () => {} }));
    try {
      open("2 uova\nsale");
      await formRowMenu("Ingredienti", 1, "Togli");
      await waitFor(() => expect(screen.getByRole("button", { name: "Altro, riga 1 degli ingredienti" })).toHaveFocus());
      // No row left: the way back is what remains.
      await formRowMenu("Ingredienti", 1, "Togli");
      expect(formRowTexts("Ingredienti")).toEqual([""]);
      await waitFor(() => expect(screen.getByRole("button", { name: "Rimettila" })).toHaveFocus());
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("an empty row removed keeps the written one restorable; a move is only announced", async () => {
    open("2 uova\nsale\npepe");
    await formRowMenu("Ingredienti", 1, "Togli");
    expect(screen.getByText("Tolta: «2 uova»")).toBeInTheDocument();
    await userEvent.clear(formRows("Ingredienti")[0]!);
    await formRowMenu("Ingredienti", 1, "Togli");
    expect(formRowTexts("Ingredienti")).toEqual(["pepe", ""]);
    await userEvent.type(formRows("Ingredienti")[1]!, "olio");
    await formRowMenu("Ingredienti", 1, "Sposta giù");
    expect(screen.getByText("Riga spostata: ora è la 2 di 2.")).toHaveClass("visually-hidden");
    const back = screen.getByRole("button", { name: "Rimettila" });
    expect(back).toHaveAccessibleDescription("Tolta: «2 uova»");
    await userEvent.click(back);
    expect([...formRowTexts("Ingredienti")].sort()).toEqual(["", "2 uova", "olio", "pepe"]);
  });

  it("the empty row has no menu, and neither the last row nor Alt goes past it", async () => {
    open("2 uova\nsale");
    expect(screen.getAllByRole("button", { name: /^Altro, .*ingredienti/ })).toHaveLength(2);
    await userEvent.click(formRows("Ingredienti")[1]!);
    await userEvent.keyboard("{Alt>}{ArrowDown}{/Alt}");
    expect(formRowTexts("Ingredienti")).toEqual(["2 uova", "sale", ""]);
    await userEvent.click(screen.getByRole("button", { name: "Altro, riga 2 degli ingredienti" }));
    expect(await screen.findByRole("menuitem", { name: "Sposta giù" })).toHaveAttribute("aria-disabled", "true");
  });

  it("the row menu works from the keyboard", async () => {
    open("2 uova\nsale");
    screen.getByRole("button", { name: "Altro, riga 2 degli ingredienti" }).focus();
    await userEvent.keyboard("{Enter}");
    expect(await screen.findByRole("menuitem", { name: "Sposta su" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(formRowTexts("Ingredienti")).toEqual(["sale", "2 uova", ""]);
    await waitFor(() => expect(screen.getByRole("button", { name: "Altro, riga 1 degli ingredienti" })).toHaveFocus());
  });

  it("«Dividi in parti»: a part with a name and no «:» to know about", async () => {
    const { saved } = open("4 tuorli");
    await userEvent.click(screen.getByRole("button", { name: "Dividi in parti" }));
    expect(screen.getByRole("textbox", { name: "Nome della parte, riga 2" })).toHaveFocus();
    // Asked twice, it is still one.
    await userEvent.click(screen.getByRole("button", { name: "Dividi in parti" }));
    await userEvent.keyboard("Per la crema{enter}50 g di pecorino");
    expect(formRowTexts("Ingredienti")).toEqual(["4 tuorli", "Per la crema", "50 g di pecorino", ""]);
    await formRowMenu("Ingredienti", 1, "Inizia una parte da qui");
    await waitFor(() => expect(formRows("Ingredienti")[0]).toHaveFocus());
    await userEvent.keyboard("Base");
    expect((await saved()).ingredients).toMatchObject([
      { section: "Base", rawText: "4 tuorli" },
      { section: "Per la crema", rawText: "50 g di pecorino" },
    ]);
  });

  it("a part and a line never melt into one; an empty part goes with Backspace", async () => {
    open("4 tuorli\nPer la crema:\nsale");
    await userEvent.click(formRows("Ingredienti")[2]!);
    formRows("Ingredienti")[2]!.setSelectionRange(0, 0);
    await userEvent.keyboard("{Backspace}");
    expect(formRowTexts("Ingredienti")).toEqual(["4 tuorli", "Per la crema", "sale", ""]);
    expect(formRows("Ingredienti")[1]).toHaveFocus();
    await userEvent.clear(formRows("Ingredienti")[1]!);
    await userEvent.keyboard("{Backspace}");
    expect(formRowTexts("Ingredienti")).toEqual(["4 tuorli", "sale", ""]);
  });

  it("puts a removed row back in its place after a move and a paste", async () => {
    open("a\nb\nc\nd");
    await formRowMenu("Ingredienti", 3, "Togli");
    await formRowMenu("Ingredienti", 2, "Sposta su");
    await userEvent.click(formRows("Ingredienti")[2]!);
    await userEvent.paste("\nx\ny");
    expect(formRowTexts("Ingredienti")).toEqual(["b", "a", "d", "x", "y", ""]);
    await userEvent.click(screen.getByRole("button", { name: "Rimettila" }));
    expect(formRowTexts("Ingredienti")).toEqual(["b", "c", "a", "d", "x", "y", ""]);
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
    await formRowMenu("Ingredienti", 4, "Sposta su");
    expect(formRows("Ingredienti")[2]).toHaveAccessibleDescription("Nome troppo lungo.");
    await userEvent.type(formRows("Ingredienti")[2]!, " fino");
    expect(formRows("Ingredienti")[2]).not.toHaveAttribute("aria-invalid");
  });

  it("times: a step changed after its time was taken: the label goes, the new time is offered", async () => {
    open("2 uova", "Cuocete per 20 minuti.");
    await userEvent.click(screen.getByRole("button", { name: "Sì, 20 min per la cottura" }));
    fireEvent.change(formRows("Procedimento")[0]!, { target: { value: "Cuocete per 30 minuti." } });
    expect(screen.getByLabelText("Cottura")).toHaveValue("20");
    expect(screen.queryByText("dai passaggi")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Sì, 30 min per la cottura" }));
    expect(screen.getByLabelText("Cottura")).toHaveValue("30");
    expect(screen.getByText("dai passaggi")).toBeInTheDocument();
  });

  it("times: read in the steps, they enter only with a tap; without the preparation no total is proposed", async () => {
    const { saved } = open("2 uova", "Cuocete per 20 minuti.\nLasciate riposare 1 ora.");
    await userEvent.click(screen.getByRole("button", { name: "Sì, 20 min per la cottura" }));
    expect(screen.getByLabelText("Cottura")).toHaveValue("20");
    expect(screen.getByLabelText("Cottura")).toHaveFocus();
    expect(screen.queryByText(/^In tutto fanno/)).toBeNull();
    // Nothing enters by itself: resting is only proposed, so it is saved unknown.
    expect((await saved()).times).toMatchObject({ prepMinutes: null, cookMinutes: 20, restMinutes: null, totalMinutes: null, totalIsDerived: false });
  });

  it("times: the total is proposed and enters only with «Sì»; then it follows its phases, and one written by hand wins", async () => {
    const { saved } = open("2 uova");
    await userEvent.type(screen.getByLabelText("Preparazione"), "10");
    await userEvent.type(screen.getByLabelText("Cottura"), "15");
    expect(screen.getByText(/In tutto fanno 25 minuti\?/, { selector: "p:not([role])" })).toBeInTheDocument();
    expect((await saved()).times).toMatchObject({ restMinutes: null, totalMinutes: null });
    await userEvent.click(screen.getByRole("button", { name: "Sì, 25 min" }));
    expect(screen.getByLabelText("In tutto")).toHaveValue("25");
    expect(screen.getByLabelText("In tutto")).toHaveFocus();
    // The unknown rest stays unknown: the total is what the person said.
    expect((await saved()).times).toMatchObject({ restMinutes: null, totalMinutes: 25, totalIsDerived: false });
    await userEvent.type(screen.getByLabelText("Riposo"), "0");
    await userEvent.click(screen.getByRole("button", { name: "Sì, 25 min" }));
    expect((await saved()).times).toMatchObject({ restMinutes: 0, totalMinutes: 25, totalIsDerived: true });
    await userEvent.type(screen.getByLabelText("Cottura"), "0");
    expect(screen.getByLabelText("In tutto")).toHaveValue("160");
    await userEvent.clear(screen.getByLabelText("In tutto"));
    await userEvent.type(screen.getByLabelText("In tutto"), "45");
    expect((await saved()).times).toMatchObject({ prepMinutes: 10, cookMinutes: 150, totalMinutes: 45, totalIsDerived: false });
  });

  it("doses: people, pieces, a weight or words, each with its own box, and nothing lost on the way", async () => {
    const { saved } = open("2 uova");
    const choose = (name: string) => userEvent.click(screen.getByRole("radio", { name }));
    const kinds = within(screen.getByRole("radiogroup", { name: "Dosi per" }));
    expect(kinds.getAllByRole("radio").map((r) => r.parentElement!.textContent)).toEqual(["Persone", "Pezzi", "Peso", "Altro"]);
    expect(screen.getByRole("radio", { name: "Persone" })).toBeChecked();
    expect((await saved()).yield).toEqual({ raw: null, kind: "unknown", value: null });
    await userEvent.click(screen.getByRole("button", { name: "Una persona in più" }));
    await userEvent.click(screen.getByRole("button", { name: "Una persona in meno" }));
    expect(screen.getByLabelText("Quante persone")).toHaveValue("3");
    expect((await saved()).yield).toEqual({ raw: "3 persone", kind: "servings", value: "3" });

    await choose("Pezzi");
    // Four people are not four pieces.
    expect(screen.getByLabelText("Quanti pezzi")).toHaveValue("");
    await userEvent.type(screen.getByLabelText("Quanti pezzi"), "12");
    expect((await saved()).yield).toEqual({ raw: "12 pezzi", kind: "pieces", value: "12" });
    await userEvent.type(screen.getByLabelText("Che pezzi sono"), "bignè");
    expect((await saved()).yield).toEqual({ raw: "12 bignè", kind: "pieces", value: "12" });

    await choose("Peso");
    await userEvent.type(screen.getByLabelText("Quanto pesa"), "1,5");
    await choose("kg");
    expect(screen.getByLabelText("Quanto pesa")).toHaveValue("1,5");
    expect((await saved()).yield).toEqual({ raw: "1,5 kg", kind: "weight", value: "1500" });

    await choose("Altro");
    await userEvent.type(screen.getByLabelText("Dosi a parole"), "una teglia");
    expect(screen.getByLabelText("Dosi a parole")).toHaveAccessibleDescription(/Resta scritto così/);
    expect((await saved()).yield).toEqual({ raw: "una teglia", kind: "unknown", value: null });

    await choose("Pezzi");
    expect(screen.getByLabelText("Che pezzi sono")).toHaveValue("bignè");
    expect((await saved()).yield.raw).toBe("12 bignè");
    await choose("Peso");
    expect((await saved()).yield.raw).toBe("1,5 kg");
    await choose("Persone");
    expect((await saved()).yield.raw).toBe("3 persone");
    await choose("Altro");
    expect((await saved()).yield.raw).toBe("una teglia");
  });

  it("the title is one line of text; Enter goes on to the ingredients", async () => {
    const { onSave } = open();
    const title = screen.getByLabelText("Titolo");
    await userEvent.click(title);
    await userEvent.paste(" al\nforno");
    expect(title).toHaveValue("Prova al forno");
    await userEvent.keyboard("{Enter}");
    expect(formRows("Ingredienti")[0]).toHaveFocus();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("«Altri dettagli» is closed and says what is chosen; an error in there opens it", async () => {
    stubApi({ "POST /ingredients/resolve": () => json({ items: [] }) });
    const onSave = async () => {
      throw new ApiError(422, "VALIDATION_FAILED", "Alcuni campi non sono validi.", { "recipe.description": ["Troppo lunga."] });
    };
    renderUi(<RecipeForm initial={{ ...EMPTY, title: "Prova", description: "Buona", difficulty: "easy", occasions: ["natale"] }} submitLabel="Salva" onSave={onSave} />);
    const summary = screen.getByText("Altri dettagli").closest("summary")!;
    expect(summary).toHaveTextContent("con descrizione · Facile · Natale");
    expect(summary.closest("details")).not.toHaveAttribute("open");
    await userEvent.click(screen.getByRole("button", { name: "Salva" }));
    await waitFor(() => expect(summary.closest("details")).toHaveAttribute("open"));
    await waitFor(() => expect(screen.getByLabelText("Descrizione")).toHaveFocus());
    expect(screen.getByLabelText("Descrizione")).toHaveAccessibleDescription("Troppo lunga.");
  });

  it("a note of the import sits by its field and goes once dealt with", async () => {
    stubApi({ "POST /ingredients/resolve": () => json({ items: [] }) });
    const notes = [
      { field: "title", level: "warning", message: "Il titolo è provvisorio." },
      { field: "steps", level: "warning", message: "La didascalia non ha il procedimento." },
      { field: "times", level: "info", message: "Solo da sapere." },
    ] as const;
    renderUi(<RecipeForm initial={{ ...EMPTY, title: "Prova" }} notes={notes} submitLabel="Salva" onSave={async () => ({ id: "x", slug: "x" })} />);
    expect(screen.queryByText("Solo da sapere.")).toBeNull();
    // By the field a few words; the whole note is said once, by the page.
    expect(screen.queryByText("Il titolo è provvisorio.")).toBeNull();
    expect(screen.getByText("Dagli un titolo tuo.")).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Titolo"), " mia");
    expect(screen.queryByText("Dagli un titolo tuo.")).toBeNull();
    expect(screen.getByText("Manca il procedimento.")).toBeInTheDocument();
    await userEvent.type(formRows("Procedimento")[0]!, "Mescolate.");
    expect(screen.queryByText("Manca il procedimento.")).toBeNull();
  });
});

describe("recipe form: nothing lost, nothing sent by surprise", { timeout: 15_000 }, () => {
  type Over = Partial<Parameters<typeof RecipeForm>[0]>;
  function open(state: Partial<typeof EMPTY> = {}, over: Over = {}) {
    stubApi({ "POST /ingredients/resolve": () => json({ items: [] }) });
    const onSave = vi.fn(async (_: RecipeInput) => ({ id: "x", slug: "x" }));
    const page = (
      <>
        <Link to="/altrove">Vai altrove</Link>
        <RecipeForm initial={{ ...EMPTY, title: "Prova", ...state }} submitLabel="Salva" onSave={onSave} {...over} />
      </>
    );
    const { router } = renderRoutes(
      [
        { path: "/", element: page },
        { path: "*", element: <p>Altra pagina</p> },
      ],
      "/",
    );
    return { onSave, router };
  }
  const refuse = (errors: Record<string, string[]>) => async () => {
    throw new ApiError(422, "VALIDATION_FAILED", "Alcuni campi non sono validi.", errors);
  };
  const save = () => userEvent.click(screen.getByRole("button", { name: "Salva" }));
  const unloading = () => {
    const e = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  };

  it("a long list pasted in the name of a part arrives whole; a name typed stops at its limit", async () => {
    open();
    await userEvent.click(screen.getByRole("button", { name: "Dividi in parti" }));
    const list = Array.from({ length: 12 }, (_, i) => `${i + 1} cucchiai di farina`);
    await userEvent.paste(["Per la crema", ...list].join("\n"));
    expect(formRowTexts("Ingredienti")).toEqual(["Per la crema", ...list, ""]);
    const name = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Nome della parte, riga 1" });
    fireEvent.change(name, { target: { value: "a".repeat(90) } });
    expect(name).toHaveValue("a".repeat(80));
  });

  it("«Per la crema:» written by hand is a part once left, and the line below does not melt into it", async () => {
    open({ ingredients: rowsFromText("sale") });
    fireEvent.change(formRows("Ingredienti")[1]!, { target: { value: "Per la crema:" } });
    await formRowMenu("Ingredienti", 1, "Sposta giù");
    expect(formRowTexts("Ingredienti")).toEqual(["Per la crema:", "sale", ""]);
    await userEvent.click(formRows("Ingredienti")[1]!);
    formRows("Ingredienti")[1]!.setSelectionRange(0, 0);
    await userEvent.keyboard("{Backspace}");
    expect(formRowTexts("Ingredienti")).toEqual(["Per la crema:", "sale", ""]);
    expect(formRows("Ingredienti")[0]).toHaveFocus();
    await userEvent.click(formRows("Ingredienti")[1]!);
    expect(formRowTexts("Ingredienti")).toEqual(["Per la crema", "sale", ""]);
    expect(screen.getByRole("textbox", { name: "Nome della parte, riga 1" })).toBeInTheDocument();
  });

  it("a number of people too long is not cut into another", async () => {
    open();
    const field = screen.getByLabelText("Quante persone");
    await userEvent.type(field, "1000");
    expect(field).toHaveValue("100");
    await userEvent.clear(field);
    await userEvent.click(field);
    await userEvent.paste("1000");
    expect(field).toHaveValue("");
  });

  it("doses opened and looked at are not a change; a refusal goes to their box, and leaves with the change", async () => {
    open({ yieldText: "Dosi per 4 persone" }, { onSave: refuse({ "recipe.yield.value": ["La resa deve essere positiva"] }) });
    expect(unloading()).toBe(false);
    await userEvent.click(screen.getByRole("radio", { name: "Peso" }));
    expect(unloading()).toBe(true);
    await userEvent.click(screen.getByRole("radio", { name: "Persone" }));
    expect(unloading()).toBe(false);
    await userEvent.click(screen.getByRole("radio", { name: "Peso" }));
    await userEvent.type(screen.getByLabelText("Quanto pesa"), "0");
    await save();
    await waitFor(() => expect(screen.getByLabelText("Quanto pesa")).toHaveFocus());
    expect(screen.getByLabelText("Quanto pesa")).toHaveAccessibleDescription("La resa deve essere positiva");
    await userEvent.type(screen.getByLabelText("Quanto pesa"), ",5");
    expect(screen.getByLabelText("Quanto pesa")).not.toHaveAttribute("aria-invalid");
  });

  it("Enter in people and minutes goes on to the next field, without saving", async () => {
    const { onSave } = open();
    await userEvent.type(screen.getByLabelText("Quante persone"), "4{Enter}");
    expect(formRows("Ingredienti")[0]).toHaveFocus();
    await userEvent.type(screen.getByLabelText("Preparazione"), "5{Enter}");
    expect(screen.getByLabelText("Cottura")).toHaveFocus();
    await userEvent.type(screen.getByLabelText("In tutto"), "9{Enter}");
    expect(screen.getByRole("button", { name: "Antipasti" })).toHaveFocus();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("an error about the whole list takes the focus there, and goes once the list changes", async () => {
    open({ steps: rowsFromText("Uno.") }, { onSave: refuse({ "recipe.steps": ["Troppi passaggi."] }) });
    await save();
    await waitFor(() => expect(formRows("Procedimento")[0]).toHaveFocus());
    expect(screen.getByRole("group", { name: "Procedimento" })).toHaveAccessibleDescription(/Troppi passaggi/);
    await userEvent.type(formRows("Procedimento")[0]!, " Due.");
    expect(screen.queryByText("Troppi passaggi.")).toBeNull();
    // With the only field to fix changed, neither does the general message stay.
    expect(screen.queryByText("Alcuni campi non sono validi.")).toBeNull();
  });

  it("«Serve almeno un ingrediente» and «Alcuni campi non sono validi» go once it is all filled in", async () => {
    open({ title: "" }, { onSave: refuse({ title: ["Serve un titolo."], ingredients: ["Serve almeno un ingrediente"] }) });
    await save();
    expect(await screen.findByText("Serve almeno un ingrediente")).toBeInTheDocument();
    expect(screen.getByText("Alcuni campi non sono validi.")).toBeInTheDocument();
    // The form goes to the first field to fix a frame later: writing before that would end up there.
    await waitFor(() => expect(screen.getByLabelText("Titolo")).toHaveFocus());
    await userEvent.type(formRows("Ingredienti")[0]!, "2 uova");
    expect(screen.queryByText("Serve almeno un ingrediente")).toBeNull();
    // The title is still to fix.
    expect(screen.getByText("Alcuni campi non sono validi.")).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Titolo"), "Frittata");
    expect(screen.queryByText("Alcuni campi non sono validi.")).toBeNull();
  });

  it("an empty number says nothing that looks like a sign, and the title has its label", () => {
    open();
    expect(document.querySelector('[placeholder="–"]')).toBeNull();
    expect(screen.getByText("Titolo", { selector: "label" })).toBeInTheDocument();
  });

  it("an error about the total marks the total only, with the focus; like the title's, it goes when corrected", async () => {
    open({ minutes: { prep: "10", cook: "", rest: "", total: "99999" } }, { onSave: refuse({ "recipe.times.totalMinutes": ["Troppi minuti."], "recipe.title": ["Titolo troppo corto."] }) });
    await save();
    await waitFor(() => expect(screen.getByLabelText("Titolo")).toHaveFocus());
    await userEvent.type(screen.getByLabelText("Titolo"), " mia");
    expect(screen.queryByText("Titolo troppo corto.")).toBeNull();
    const total = screen.getByLabelText("In tutto");
    expect(total).toHaveAttribute("aria-invalid", "true");
    expect(total).toHaveAccessibleDescription(/Troppi minuti/);
    for (const other of ["Preparazione", "Cottura", "Riposo"]) expect(screen.getByLabelText(other)).not.toHaveAttribute("aria-invalid");
    await userEvent.clear(total);
    await userEvent.type(total, "40");
    expect(total).not.toHaveAttribute("aria-invalid");
    expect(screen.queryByText("Troppi minuti.")).toBeNull();
  });

  it("the focus goes to the total when it is the only field refused", async () => {
    open({}, { onSave: refuse({ "times.totalMinutes": ["Troppi minuti."] }) });
    await save();
    await waitFor(() => expect(screen.getByLabelText("In tutto")).toHaveFocus());
  });

  it("asks before leaving with changes not saved, and only then", async () => {
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    const { router } = open();
    expect(unloading()).toBe(false);
    await userEvent.type(screen.getByLabelText("Titolo"), " mia");
    expect(unloading()).toBe(true);
    await userEvent.click(screen.getByRole("link", { name: "Vai altrove" }));
    expect(confirm).toHaveBeenCalledOnce();
    expect(router.state.location.pathname).toBe("/");
    expect(screen.getByLabelText("Titolo")).toHaveValue("Prova mia");
    confirm.mockReturnValue(true);
    await userEvent.click(screen.getByRole("link", { name: "Vai altrove" }));
    expect(await screen.findByText("Altra pagina")).toBeInTheDocument();
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(unloading()).toBe(false);
  });

  it("does not ask with nothing changed, nor after saving", async () => {
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    const { router } = open();
    await userEvent.type(screen.getByLabelText("Titolo"), " mia");
    await save();
    expect(await screen.findByText("Altra pagina")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/ricette/x/x");
    expect(confirm).not.toHaveBeenCalled();
  });
});
