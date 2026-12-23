import type { CookingRecord, RecipeSummary } from "@boh/contracts";
import { addDays, zonedDate } from "@boh/domain";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { json, renderRoutes, stubApi } from "../../test-utils.tsx";
import { byDay, dayTitle } from "./HistoryPage.tsx";

const LAZY = { timeout: 8000 };
const today = zonedDate(new Date());
const at = (day: string, hour = "19:00") => `${day}T${hour}:00.000Z`;

const recipe = (id: string, title: string): RecipeSummary => ({
  id,
  slug: title.toLowerCase().replace(/\s+/g, "-"),
  title,
  description: null,
  visibility: "public",
  status: "ready",
  isOwn: false,
  isFavorite: false,
  attribution: { sourceKey: "boh-fame", sourceName: "Boh, fame.", author: null, url: null },
  imageUrl: null,
  imageAlt: null,
  categories: ["primi"],
  difficulty: "easy",
  times: { prepMinutes: 10, cookMinutes: 15, restMinutes: null, activeMinutes: null, totalMinutes: 25, totalIsDerived: false },
  yield: { raw: "2 persone", kind: "servings", value: "2" },
  ingredientCount: 4,
  dietary: null,
});

const record = (n: number, title: string, cookedAt: string, over: Partial<CookingRecord> = {}): CookingRecord => {
  const id = `${n}`.repeat(8) + "-1111-4111-8111-111111111111";
  return { id, recipeId: id, recipeVersionId: id, title, recipe: recipe(id, title), servings: 2, cookedAt, feedback: null, note: null, consumption: null, version: 0, ...over };
};

const show = (records: CookingRecord[], handlers: Parameters<typeof stubApi>[0] = {}) => {
  const fetchMock = stubApi({
    "GET /meta": () => json({ name: "Boh, fame.", demoMode: false, engineVersion: "2", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } }),
    "GET /me": () =>
      json({
        principalId: "99999999-9999-4999-8999-999999999999",
        kind: "account",
        expiresAt: at(addDays(today, 1)),
        account: { provider: "pocketid", email: null },
        preferences: { locale: "it-IT", theme: "system", version: 0 },
      }),
    "GET /houses": () => json({ items: [] }),
    "GET /cooking-records": () => json({ items: records }),
    ...handlers,
  });
  return { fetchMock, ...renderRoutes(routes, "/storico") };
};

beforeEach(() => {
  window.localStorage.clear();
  vi.stubGlobal("matchMedia", () => ({ matches: false, media: "", addEventListener: () => {}, removeEventListener: () => {} }));
});
afterEach(() => vi.unstubAllGlobals());

describe("i giorni dello storico", () => {
  it("«Oggi», «Ieri», poi il giorno, con l'anno se è un altro", () => {
    expect(dayTitle("2026-12-22", "2026-12-22")).toBe("Oggi");
    expect(dayTitle("2026-12-21", "2026-12-22")).toBe("Ieri");
    expect(dayTitle("2026-12-20", "2026-12-22")).toBe("Domenica 20 dicembre");
    expect(dayTitle("2025-12-31", "2026-01-01")).toBe("Ieri");
    expect(dayTitle("2025-12-20", "2026-01-01")).toBe("Sabato 20 dicembre 2025");
  });

  it("un gruppo per giorno, con il giorno di qui e non quello UTC", () => {
    const days = byDay([record(1, "Dopo mezzanotte", "2026-12-21T23:30:00.000Z"), record(2, "Cena", "2026-12-21T19:00:00.000Z"), record(3, "Pranzo", "2026-12-21T12:00:00.000Z")]);
    expect(days.map((d) => [d.day, d.records.map((r) => r.title)])).toEqual([
      ["2026-12-22", ["Dopo mezzanotte"]],
      ["2026-12-21", ["Cena", "Pranzo"]],
    ]);
  });
});

describe("Boh, storico", { timeout: 20_000 }, () => {
  it("dice il giorno una volta sola e solo quello che è successo", async () => {
    show([
      record(1, "Carbonara", at(today, "12:00"), {
        note: "Più pepe",
        consumption: {
          pantryId: null,
          pantryName: "Casa",
          adjustments: [{ ingredientId: "88888888-8888-4888-8888-888888888888", name: "spaghetti", quantity: { value: "200", unit: "g" } }],
          notSubtracted: [],
        },
      }),
      record(2, "Frittata", at(today, "11:00"), { calendar: { houseName: "Casa Milano" } }),
      record(3, "Risotto", at(addDays(today, -1)), { recipe: null, recipeId: null, servings: null }),
    ]);
    expect(await screen.findByRole("heading", { level: 2, name: "Oggi" }, LAZY)).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(["Oggi", "Ieri"]);

    const [carbonara, frittata, risotto] = ["Carbonara", "Frittata", "Risotto"].map((t) => screen.getByRole("heading", { level: 3, name: t }).closest("li")!);
    expect(within(carbonara!).getByRole("link", { name: "Carbonara" })).toHaveAttribute("href", expect.stringMatching(/^\/ricette\/.+\/carbonara$/));
    expect(carbonara).toHaveTextContent("Per 2");
    expect(carbonara).toHaveTextContent(/Tolto dalla dispensa «Casa»: spaghetti 200\sg/);
    expect(carbonara).toHaveTextContent("«Più pepe»");
    expect(frittata).not.toHaveTextContent(/dispensa/);
    expect(frittata).toHaveTextContent("Dal calendario di Casa Milano");
    expect(carbonara).not.toHaveTextContent(/calendario/);
    expect(within(risotto!).queryByRole("link")).toBeNull();
    expect(risotto).toHaveTextContent("Ricetta non più disponibile");

    // Nothing to cook again without the recipe.
    const user = userEvent.setup();
    await user.click(within(risotto!).getByRole("button", { name: "Altro, Risotto" }));
    expect((await screen.findAllByRole("menuitem")).map((i) => i.textContent)).toEqual(["Aggiungi una nota", "Togli"]);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(within(risotto!).getByRole("button", { name: "Altro, Risotto" })).toHaveFocus());
  });

  it("il giudizio si dà, si vede e si toglie", async () => {
    const user = userEvent.setup();
    let now = record(1, "Carbonara", at(today));
    const sent: unknown[] = [];
    show([now], {
      [`PATCH /cooking-records/${now.id}`]: (init) => {
        const body = JSON.parse(String(init?.body));
        sent.push(body);
        now = { ...now, feedback: body.feedback, version: now.version + 1 };
        return json(now);
      },
    });
    const group = await screen.findByRole("group", { name: "Com'è andata: Carbonara" }, LAZY);
    const again = within(group).getByRole("button", { name: "Rifarei" });
    await user.click(again);
    await waitFor(() => expect(again).toHaveAttribute("aria-pressed", "true"));
    expect(again).toHaveFocus();
    await user.click(again);
    await waitFor(() => expect(again).toHaveAttribute("aria-pressed", "false"));
    expect(sent).toEqual([
      { feedback: "again", expectedVersion: 0 },
      { feedback: null, expectedVersion: 1 },
    ]);
  });

  it("la nota si scrive lì e il fuoco torna sui puntini", async () => {
    const user = userEvent.setup();
    const first = record(1, "Carbonara", at(today));
    show([first], { [`PATCH /cooking-records/${first.id}`]: (init) => json({ ...first, note: JSON.parse(String(init?.body)).note, version: 1 }) });
    const more = await screen.findByRole("button", { name: "Altro, Carbonara" }, LAZY);
    await user.click(more);
    await user.click(await screen.findByRole("menuitem", { name: "Aggiungi una nota" }));
    const field = await screen.findByLabelText("Nota privata");
    await waitFor(() => expect(field).toHaveFocus());
    await user.type(field, "Più pepe");
    await user.click(screen.getByRole("button", { name: "Salva" }));
    expect(await screen.findByText("«Più pepe»")).toBeInTheDocument();
    expect(screen.queryByLabelText("Nota privata")).toBeNull();
    expect(more).toHaveFocus();
    await user.click(more);
    expect(await screen.findByRole("menuitem", { name: "Modifica la nota" })).toBeInTheDocument();
  });

  it("«Modifica la nota» con la nota già aperta tiene quello che si stava scrivendo", async () => {
    const user = userEvent.setup();
    show([record(1, "Carbonara", at(today), { note: "Più pepe" })]);
    const edit = async () => {
      await user.click(await screen.findByRole("button", { name: "Altro, Carbonara" }, LAZY));
      await user.click(await screen.findByRole("menuitem", { name: "Modifica la nota" }));
    };
    await edit();
    const field = await screen.findByLabelText("Nota privata");
    await waitFor(() => expect(field).toHaveFocus());
    await user.type(field, " e meno sale");
    await edit();
    await waitFor(() => expect(field).toHaveFocus());
    expect(field).toHaveValue("Più pepe e meno sale");
    // Closed and opened again, it starts from the note that is saved.
    await user.click(screen.getByRole("button", { name: "Annulla" }));
    await edit();
    expect(await screen.findByLabelText("Nota privata")).toHaveValue("Più pepe");
  });

  it("avvisa di quello che chi legge non mangia", async () => {
    const check = (status: "incompatible" | "unverified", contains: string[]) => ({ status, contains, notes: [], unrecognised: [] });
    show([
      record(1, "Carbonara", at(today), { recipe: { ...recipe("1", "Carbonara"), dietary: check("incompatible", ["glutine", "uova"]) } }),
      record(2, "Risotto", at(today), { recipe: { ...recipe("2", "Risotto"), dietary: check("unverified", []) } }),
      record(3, "Frittata", at(today)),
    ]);
    const row = async (title: string) => (await screen.findByRole("heading", { level: 3, name: title }, LAZY)).closest("li")!;
    expect(await row("Carbonara")).toHaveTextContent("Contiene: glutine, uova");
    expect(await row("Risotto")).toHaveTextContent("Da controllare");
    expect(await row("Frittata")).not.toHaveTextContent(/Contiene|Da controllare/);
  });

  it("lasciata aperta fino a domani, al ritorno «Oggi» è diventato «Ieri»", async () => {
    show([record(1, "Carbonara", at(today))]);
    expect(await screen.findByRole("heading", { level: 2, name: "Oggi" }, LAZY)).toBeInTheDocument();
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(at(addDays(today, 1), "11:00")) });
    try {
      act(() => void window.dispatchEvent(new Event("focus")));
      expect(screen.getByRole("heading", { level: 2, name: "Ieri" })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("tolta l'ultima, il fuoco va al titolo della pagina", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("confirm", () => true);
    const only = record(1, "Carbonara", at(today));
    show([only], { [`DELETE /cooking-records/${only.id}`]: () => new Response(null, { status: 204 }) });
    await user.click(await screen.findByRole("button", { name: "Altro, Carbonara" }, LAZY));
    await user.click(await screen.findByRole("menuitem", { name: "Togli" }));
    expect(await screen.findByText("Ancora niente qui")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 })).toHaveFocus());
  });

  it("«Togli» chiede conferma, poi il fuoco va alla riga che ne prende il posto", async () => {
    const user = userEvent.setup();
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    const [first, second] = [record(1, "Carbonara", at(today)), record(2, "Frittata", at(addDays(today, -1)))];
    const { fetchMock } = show([first, second], { [`DELETE /cooking-records/${first.id}`]: () => new Response(null, { status: 204 }) });
    const remove = async () => {
      await user.click(await screen.findByRole("button", { name: "Altro, Carbonara" }, LAZY));
      await user.click(await screen.findByRole("menuitem", { name: "Togli" }));
    };
    await remove();
    expect(confirm).toHaveBeenCalledWith("Togliere «Carbonara» dallo storico? La dispensa non torna com'era.");
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);

    confirm.mockReturnValue(true);
    await remove();
    await waitFor(() => expect(screen.queryByText("Carbonara")).toBeNull());
    expect(screen.queryByRole("heading", { name: "Oggi" })).toBeNull();
    await waitFor(() => expect(screen.getByRole("button", { name: "Altro, Frittata" })).toHaveFocus());
  });
});
