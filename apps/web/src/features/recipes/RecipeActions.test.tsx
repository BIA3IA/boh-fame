import type { PantryOutlook, PantrySummary, RecipeDetail, ShoppingListSummary } from "@boh/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { json, apiError, deferred, renderRoutes, stubApi, type Handler } from "../../test-utils.tsx";
import { RecipeActions } from "./RecipeActions.tsx";

const RECIPE = "44444444-4444-4444-8444-444444444444";
const VERSION = "88888888-8888-4888-8888-888888888888";
const HOUSE = "33333333-3333-4333-8333-333333333333";
const PANTRY = "55555555-5555-4555-8555-555555555555";
const ME = "99999999-9999-4999-8999-999999999999";
const NOW = "2026-12-21T10:00:00.000Z";

const recipe: RecipeDetail = {
  id: RECIPE,
  slug: "carbonara",
  title: "Carbonara",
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
  ingredientCount: 0,
  dietary: null,
  version: 0,
  currentVersion: { id: VERSION, revision: 1, createdAt: NOW },
  shownVersion: { id: VERSION, revision: 1, createdAt: NOW },
  versions: [{ id: VERSION, revision: 1, createdAt: NOW }],
  occasions: [],
  attributes: [],
  ingredients: [],
  steps: [],
  capabilities: { canEdit: false, canScale: true, canShowInstructions: true, canShowImage: false, canEstimateCost: true },
};

const list = (id: string, name: string, updatedAt: string, over: Partial<ShoppingListSummary> = {}): ShoppingListSummary => ({
  id,
  name,
  owner: { kind: "me" },
  canDelete: true,
  status: "active",
  recipeTitles: [],
  recipes: [],
  itemCount: 1,
  checkedCount: 0,
  version: 0,
  createdAt: NOW,
  updatedAt,
  ...over,
});
const SATURDAY = list("a1111111-1111-4111-8111-111111111111", "Spesa di sabato", "2026-12-21T09:00:00.000Z");
const PARTY = list("a2222222-2222-4222-8222-222222222222", "Festa di compleanno", "2026-12-21T10:00:00.000Z");
const ARCHIVED = list("a3333333-3333-4333-8333-333333333333", "Vecchia", "2026-12-21T11:00:00.000Z", { status: "archived" });

const pantry: PantrySummary = { id: PANTRY, name: "Casa", owner: { kind: "me" }, canDelete: true, version: 0, createdAt: NOW, updatedAt: NOW };
const outlook: PantryOutlook = {
  pantryId: PANTRY,
  staples: [],
  restock: [{ ingredient: { id: VERSION, name: "burro" }, reason: "finished", recorded: null, threshold: null, suggested: null, lastEvent: null, inList: null }],
  expiring: [],
};

/** The page around the actions: the version one is looking at can change under them. */
function Page({ recipe, isOld }: { recipe: RecipeDetail; isOld: boolean }) {
  const [old, setOld] = useState(isOld);
  return (
    <>
      <button type="button" onClick={() => setOld(true)}>
        Versione vecchia
      </button>
      <RecipeActions recipe={recipe} target="4" choices={{ alternatives: {}, optionals: [], rounding: {} }} cookHref="/cucina/x" isOld={old} />
    </>
  );
}

function show({ kind = "account", lists = [], houses = [], handlers = {}, over = {}, isOld = false }: { kind?: "account" | "guest"; lists?: ShoppingListSummary[]; houses?: string[]; handlers?: Record<string, Handler>; over?: Partial<RecipeDetail>; isOld?: boolean } = {}) {
  const me = { principalId: ME, kind, expiresAt: NOW, account: kind === "account" ? { provider: "pocketid", email: null } : null, preferences: { locale: "it-IT", theme: "system", version: 0 } };
  const fetchMock = stubApi({
    "GET /meta": () => json({ name: "Boh, fame.", demoMode: false, engineVersion: "2", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } }),
    "GET /me": () => json(me),
    "POST /sessions/guest": () => json(me),
    "GET /houses": () => json({ items: houses.map((name, i) => ({ id: i ? `b${i}111111-1111-4111-8111-111111111111` : HOUSE, name, role: "admin", memberCount: 2, newCalendarComments: 0 })), maxHouses: 5 }),
    [`GET /houses/${HOUSE}/pantries`]: () => json({ items: [] }),
    [`GET /houses/${HOUSE}/shopping-lists`]: () => json({ items: [] }),
    "GET /shopping-lists": () => json({ items: lists }),
    "GET /pantries": () => json({ items: [pantry] }),
    [`GET /pantries/${PANTRY}/outlook`]: () => json(outlook),
    "GET /sales-contexts": () => json({ items: [] }),
    "GET /calendars": () => json({ items: [{ id: VERSION, owner: { kind: "me" }, settings: { pinnedSlots: [], weekdayMaxMinutes: null }, version: 0 }] }),
    ...handlers,
  });
  const rendered = renderRoutes(
    [
      {
        path: "/",
        element: <Page recipe={{ ...recipe, ...over }} isOld={isOld} />,
      },
      { path: "*", element: <p>Altra pagina</p> },
    ],
    "/",
  );
  const posts = () => fetchMock.mock.calls.filter(([url, init]) => init?.method === "POST" && !url.includes("/sessions/")).map(([url, init]) => ({ url, body: JSON.parse(String(init!.body)), key: new Headers(init!.headers).get("idempotency-key") }));
  const requests = (path: string) => fetchMock.mock.calls.filter(([url]) => url.replace(/^\/api\/v1/, "") === path).length;
  return { ...rendered, posts, requests };
}

const openList = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await screen.findByRole("button", { name: "In lista" }));
  return within(screen.getByRole("dialog", { name: "Metti in lista" }));
};

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe("le azioni della ricetta", () => {
  it("ognuna apre la sua finestra; Esc, «Annulla» e «Chiudi» la chiudono e il fuoco torna al pulsante", async () => {
    const user = userEvent.setup();
    show();
    for (const [button, title] of [["In lista", "Metti in lista"], ["In calendario", "Metti in calendario"]] as const) {
      const opener = await screen.findByRole("button", { name: button });
      expect(screen.queryByRole("dialog")).toBeNull();
      for (const leave of [
        () => user.keyboard("{Escape}"),
        () => user.click(screen.getByRole("button", { name: "Annulla" })),
        () => user.click(screen.getByRole("button", { name: "Chiudi" })),
      ]) {
        await user.click(opener);
        expect(screen.getByRole("dialog", { name: title })).toBeInTheDocument();
        // The page behind stays still.
        expect(document.documentElement).toHaveAttribute("data-scroll-lock");
        await screen.findByRole("button", { name: "Annulla" });
        await leave();
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(document.documentElement).not.toHaveAttribute("data-scroll-lock");
        await waitFor(() => expect(opener).toHaveFocus());
      }
    }
  });

  it("le risposte di «In lista» restano quando la finestra si richiude", async () => {
    const user = userEvent.setup();
    show({ lists: [SATURDAY] });
    const panel = await openList(user);
    await user.click(await panel.findByRole("radio", { name: "Spesa di sabato" }));
    await user.keyboard("{Escape}");
    expect((await openList(user)).getByRole("radio", { name: "Spesa di sabato" })).toBeChecked();
  });

  it("mentre crea la lista la finestra non si chiude", async () => {
    const user = userEvent.setup();
    const answer = deferred<Response>();
    show({ handlers: { "POST /shopping-lists": () => answer.promise } });
    const panel = await openList(user);
    await user.click(panel.getByRole("button", { name: "Crea la lista" }));
    await user.keyboard("{Escape}");
    expect(panel.getByRole("button", { name: "Annulla" })).toBeDisabled();
    answer.resolve(apiError(503, "UNAVAILABLE", "Riprova tra poco."));
    expect(await panel.findByRole("alert")).toHaveTextContent("Riprova tra poco.");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect((await openList(user)).queryByRole("alert")).toBeNull();
  });

  it("mentre mette in calendario la finestra non si chiude; se non riesce lo dice, poi si chiude con Esc", async () => {
    const user = userEvent.setup();
    const answer = deferred<Response>();
    let tries = 0;
    show({
      handlers: {
        [`POST /calendars/${VERSION}/meals`]: () => (tries++ === 0 ? answer.promise : json({}, 201)),
      },
    });
    const opener = await screen.findByRole("button", { name: "In calendario" });
    await user.click(opener);
    const put = await screen.findByRole("button", { name: "Metti in calendario" });
    await user.click(put);
    await user.keyboard("{Escape}");
    expect(screen.getByRole("button", { name: "Annulla" })).toBeDisabled();
    expect(put).toHaveFocus();
    answer.resolve(apiError(503, "UNAVAILABLE", "Riprova tra poco."));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    await user.click(put);
    const done = await screen.findByRole("dialog", { name: "Messa in calendario" });
    expect(document.activeElement).toHaveTextContent(/ di /);
    expect(within(done).queryByRole("alert")).toBeNull();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it("chi non è entrato vede l'invito, non i pulsanti", async () => {
    show({ kind: "guest" });
    expect(await screen.findByRole("heading", { name: "Lista della spesa e preferiti" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Cucina" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "In lista" })).toBeNull();
  });

  it("una versione vecchia non va in calendario; senza ingredienti letti niente lista", async () => {
    show({ isOld: true, over: { capabilities: { ...recipe.capabilities, canEstimateCost: false } } });
    expect(await screen.findByRole("button", { name: "In lista" })).toBeDisabled();
    expect(screen.getByText("Servono ingredienti strutturati per fare una lista.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "In calendario" })).toBeNull();
  });

  it("passando a una versione vecchia la finestra del calendario sparisce con il suo pulsante", async () => {
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole("button", { name: "In calendario" }));
    expect(screen.getByRole("dialog", { name: "Metti in calendario" })).toBeInTheDocument();
    // Behind the window: as with the browser's own Back.
    fireEvent.click(screen.getByRole("button", { name: "Versione vecchia", hidden: true }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", { name: "In calendario" })).toBeNull();
  });
});

describe("la finestra «In lista»", () => {
  it("con una sola risposta possibile non fa domande", async () => {
    const user = userEvent.setup();
    const { posts, router } = show({ handlers: { "POST /shopping-lists": () => json({ ...SATURDAY, id: "new" }, 201) } });
    const panel = await openList(user);
    expect(panel.queryByText("Per chi")).toBeNull();
    expect(panel.queryByText("Dove")).toBeNull();
    // No pantry in use: nothing to buy again.
    expect(panel.queryByRole("checkbox")).toBeNull();
    expect(panel.getAllByRole("button").map((b) => b.textContent)).toEqual(["", "Crea la lista", "Annulla"]);
    await user.click(panel.getByRole("button", { name: "Crea la lista" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/liste/new"));
    expect(posts()[0]!.body).toMatchObject({ recipes: [{ recipeVersionId: VERSION, targetYield: { kind: "servings", value: "4" } }], pantryId: null, restock: false });
  });

  it("aggiunge alla lista aperta, e il pulsante dice quale", async () => {
    const user = userEvent.setup();
    const { posts, router } = show({ lists: [SATURDAY, ARCHIVED] });
    const panel = await openList(user);
    await user.click(await panel.findByRole("radio", { name: "Spesa di sabato" }));
    expect(panel.queryByText(/Senza negozio/)).toBeNull();
    await user.click(panel.getByRole("button", { name: "Aggiungi a «Spesa di sabato»" }));
    expect(router.state.location.pathname).toBe(`/liste/${SATURDAY.id}`);
    expect(router.state.location.state).toMatchObject({ add: { title: "Carbonara", recipeId: RECIPE, input: { targetYield: { value: "4" } } } });
    expect(posts()).toEqual([]);
  });

  it("con più liste le mostra tutte, dalla più recente", async () => {
    const user = userEvent.setup();
    show({ lists: [SATURDAY, PARTY, ARCHIVED] });
    const panel = await openList(user);
    await user.click(await panel.findByRole("button", { name: /Dove$/ }));
    expect((await screen.findAllByRole("option")).map((o) => o.textContent)).toEqual(["Lista nuova", "Festa di compleanno", "Spesa di sabato"]);
  });

  it("parte dalla casa scelta l'ultima volta, e cambiando casa torna a una lista nuova", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(`bohfame.owner.${ME}`, HOUSE);
    const theirs = { ...PARTY, name: "Spesa di casa", owner: { kind: "house" as const, houseId: HOUSE, houseName: "Casa Milano" } };
    const { posts, router } = show({
      houses: ["Casa Milano"],
      lists: [SATURDAY],
      handlers: {
        [`GET /houses/${HOUSE}/shopping-lists`]: () => json({ items: [theirs] }),
        [`POST /houses/${HOUSE}/shopping-lists`]: () => json({ ...theirs, id: "new" }, 201),
      },
    });
    const panel = await openList(user);
    expect(await panel.findByRole("radio", { name: "Casa Milano" })).toBeChecked();
    await user.click(await panel.findByRole("radio", { name: "Spesa di casa" }));
    await user.click(panel.getByRole("radio", { name: "Per me" }));
    expect(await panel.findByRole("radio", { name: "Spesa di sabato" })).not.toBeChecked();
    expect(panel.getByRole("radio", { name: "Lista nuova" })).toBeChecked();
    await user.click(panel.getByRole("radio", { name: "Casa Milano" }));
    await user.click(panel.getByRole("button", { name: "Crea la lista" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/liste/new"));
    expect(posts()[0]!.url).toContain(`/houses/${HOUSE}/shopping-lists`);
  });

  it("finché non sa quali case hai non chiede e non crea niente", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(`bohfame.owner.${ME}`, HOUSE);
    const houses = deferred<Response>();
    const { requests } = show({ lists: [SATURDAY], handlers: { "GET /houses": () => houses.promise } });
    const panel = await openList(user);
    expect(panel.getByRole("status")).toHaveTextContent("Guardo le liste aperte…");
    expect(panel.queryByRole("button", { name: "Crea la lista" })).toBeNull();
    expect(requests("/shopping-lists")).toBe(0);
    houses.resolve(json({ items: [{ id: HOUSE, name: "Casa Milano", role: "admin", memberCount: 2, newCalendarComments: 0 }], maxHouses: 5 }));
    expect(await panel.findByRole("radio", { name: "Casa Milano" })).toBeChecked();
    expect(requests("/shopping-lists")).toBe(0);
  });

  it("se le case non si leggono lo dice, e si riprova", async () => {
    const user = userEvent.setup();
    let ok = false;
    show({ handlers: { "GET /houses": () => (ok ? json({ items: [], maxHouses: 5 }) : apiError(503, "UNAVAILABLE")) } });
    const panel = await openList(user);
    expect(await panel.findByRole("alert")).toHaveTextContent("Non riusciamo a leggere le tue case.");
    expect(panel.queryByRole("button", { name: "Crea la lista" })).toBeNull();
    ok = true;
    await user.click(panel.getByRole("button", { name: "Riprova" }));
    expect(await panel.findByRole("button", { name: "Crea la lista" })).toBeInTheDocument();
  });

  it("dice che sta leggendo le liste, e quando non ci riesce", async () => {
    const user = userEvent.setup();
    const first = deferred<Response>();
    let answers = 0;
    const { posts } = show({ handlers: { "GET /shopping-lists": () => (answers++ === 0 ? first.promise : json({ items: [SATURDAY] })) } });
    const panel = await openList(user);
    expect(await panel.findByRole("status")).toHaveTextContent("Guardo le liste aperte…");
    // Not yet: the list one wants may be about to show up.
    await user.click(panel.getByRole("button", { name: "Crea la lista" }));
    expect(posts()).toEqual([]);
    first.resolve(apiError(503, "UNAVAILABLE"));
    expect(await panel.findByRole("alert")).toHaveTextContent("Non riusciamo a leggere le liste che hai già. Puoi farne una nuova.");
    expect(panel.getByRole("button", { name: "Crea la lista" })).not.toHaveAttribute("aria-disabled");
    await user.click(panel.getByRole("button", { name: "Riprova" }));
    expect(await panel.findByRole("radio", { name: "Spesa di sabato" })).toBeInTheDocument();
    expect(panel.queryByRole("alert")).toBeNull();
  });

  it("l'errore va via quando cambi una risposta", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem("bohfame.pantryId", PANTRY);
    show({ lists: [SATURDAY], houses: ["Casa Milano"], handlers: { "POST /shopping-lists": () => apiError(503, "UNAVAILABLE", "Riprova tra poco.") } });
    const panel = await openList(user);
    await panel.findByRole("checkbox");
    const fail = async () => {
      await user.click(panel.getByRole("button", { name: "Crea la lista" }));
      expect(await panel.findByRole("alert")).toHaveTextContent("Riprova tra poco.");
    };
    await fail();
    await user.click(panel.getByRole("checkbox"));
    expect(panel.queryByRole("alert")).toBeNull();
    await fail();
    await user.click(panel.getByRole("radio", { name: "Spesa di sabato" }));
    expect(panel.queryByRole("alert")).toBeNull();
    await user.click(panel.getByRole("radio", { name: "Lista nuova" }));
    await fail();
    await user.click(panel.getByRole("radio", { name: "Casa Milano" }));
    expect(panel.queryByRole("alert")).toBeNull();
  });

  it("«da ricomprare» solo per una lista nuova; riprovare la stessa richiesta tiene la chiave, una diversa no", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem("bohfame.pantryId", PANTRY);
    const { posts } = show({ lists: [SATURDAY], handlers: { "POST /shopping-lists": () => apiError(503, "UNAVAILABLE", "Riprova tra poco.") } });
    const panel = await openList(user);
    const butter = await panel.findByRole("checkbox", { name: "Anche burro, da ricomprare" });
    expect(butter).toBeChecked();
    await user.click(panel.getByRole("radio", { name: "Spesa di sabato" }));
    expect(panel.queryByRole("checkbox")).toBeNull();
    await user.click(panel.getByRole("radio", { name: "Lista nuova" }));

    const create = panel.getByRole("button", { name: "Crea la lista" });
    await user.click(create);
    expect(await panel.findByRole("alert")).toHaveTextContent("Riprova tra poco.");
    await user.click(create);
    await waitFor(() => expect(posts()).toHaveLength(2));
    await user.click(await panel.findByRole("checkbox"));
    await user.click(panel.getByRole("button", { name: "Crea la lista" }));
    await waitFor(() => expect(posts()).toHaveLength(3));
    const [a, b, c] = posts();
    expect(a!.body).toMatchObject({ pantryId: PANTRY, restock: true });
    expect(b!.key).toBe(a!.key);
    expect(c!.body.restock).toBe(false);
    expect(c!.key).not.toBe(a!.key);
  });
});
