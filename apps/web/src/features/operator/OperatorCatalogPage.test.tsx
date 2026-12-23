import type { Me, OperatorCatalogQueue } from "@boh/contracts";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingsPage } from "../settings/SettingsPage.tsx";
import { apiError, json, renderUi, stubApi, type Handler } from "../../test-utils.tsx";
import { OperatorCatalogPage } from "./OperatorCatalogPage.tsx";

/** The queue's own tests: no duplicates and no merges. */
const stubQueue = (handlers: Record<string, Handler>) =>
  stubApi({
    "GET /operator/catalog/duplicates": () => json({ pairs: { total: 0, items: [] }, distinct: { total: 0, items: [] } }),
    "GET /operator/catalog/merges": () => json({ total: 0, items: [] }),
    ...handlers,
  });

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const meOf = (kind: Me["kind"]): Me => ({
  principalId: ID(1),
  kind,
  expiresAt: "2027-01-01T00:00:00.000Z",
  account: kind === "guest" ? null : { provider: "pocketid", email: "bianca@example.com" },
  preferences: { locale: "it-IT", theme: "system", version: 1 },
  personalVoice: false,
});

const emptyQueue = (): OperatorCatalogQueue => ({
  counts: { unrecognized: 0, aliasProposals: 0, pendingIngredients: 0, corrections: 0, curatedReviews: 0, products: 0 },
  unrecognized: { total: 0, items: [] },
  aliasProposals: { total: 0, items: [] },
  dismissedAliases: { total: 0, items: [] },
  pendingIngredients: { total: 0, items: [] },
  corrections: { total: 0, items: [] },
  curatedReviews: { total: 0, items: [] },
  products: { total: 0, items: [] },
});

const fullQueue = (): OperatorCatalogQueue => ({
  counts: { unrecognized: 1, aliasProposals: 1, pendingIngredients: 1, corrections: 1, curatedReviews: 1, products: 1 },
  unrecognized: {
    total: 1,
    items: [
      {
        normalizedName: "zuchine bio",
        occurrences: 3,
        publicRecipeCount: 1,
        examples: [{ recipeId: ID(10), recipeTitle: "Pasta alle zucchine", rawText: "200 g di zuchine bio" }],
      },
    ],
  },
  aliasProposals: {
    total: 1,
    items: [
      {
        aliasNormalized: "parmiggiano",
        ingredient: { id: ID(20), name: "parmigiano reggiano" },
        userCount: 3,
        latestAt: "2026-12-21T08:00:00.000Z",
      },
    ],
  },
  dismissedAliases: { total: 0, items: [] },
  pendingIngredients: {
    total: 1,
    items: [
      {
        id: ID(30),
        name: "fregola sarda",
        pluralName: null,
        baseDimension: "mass",
        department: "dispensa",
        createdAt: "2026-12-21T09:00:00.000Z",
      },
    ],
  },
  corrections: {
    total: 1,
    items: [
      {
        id: ID(40),
        recipeId: ID(11),
        recipeTitle: "Frittelle veloci",
        lineId: ID(41),
        rawText: "2 cucchiai di olio di arachidi",
        lineName: "olio di arachidi",
        currentIngredient: { id: ID(21), name: "olio di semi" },
        proposedIngredient: { id: ID(22), name: "olio di arachidi" },
        createdAt: "2026-12-21T10:00:00.000Z",
      },
    ],
  },
  curatedReviews: {
    total: 1,
    items: [
      {
        lineId: ID(50),
        recipeId: ID(12),
        recipeTitle: "Carbonara classica",
        rawText: "100 g di guanciale",
        lineName: "guanciale",
        current: { id: ID(23), name: "pancetta" },
        candidates: [{ id: ID(24), name: "guanciale" }],
        markedAt: "2026-12-21T04:30:00.000Z",
      },
    ],
  },
  products: {
    total: 1,
    items: [
      {
        productId: ID(60),
        name: "Passata rustica di prova",
        brand: "Marca Prova",
        packageLabel: "700 g",
        stores: 2,
        candidates: [
          { id: ID(25), name: "passata di pomodoro", why: "extra_words" },
          { id: ID(26), name: "polpa di pomodoro", why: "similar_name" },
          { id: ID(24), name: "sugo di pomodoro", why: "brand_missing" },
        ],
      },
    ],
  },
});

afterEach(() => vi.unstubAllGlobals());

describe("OperatorCatalogPage (step 9a)", () => {
  it("blocks normal accounts and guests without calling GET /operator/catalog/queue", async () => {
    for (const kind of ["account", "guest"] as const) {
      const fetchMock = stubQueue({
        "GET /me": () => json(meOf(kind)),
      });
      const { unmount } = renderUi(<OperatorCatalogPage />, { path: "/operatore/catalogo" });
      expect(await screen.findByRole("heading", { name: "Area riservata" })).toBeInTheDocument();
      const calledQueue = fetchMock.mock.calls.some(([url]) => String(url).includes("/operator/catalog/queue"));
      expect(calledQueue).toBe(false);
      unmount();
    }
  });

  it("shows empty state when all 6 sections are empty", async () => {
    stubQueue({
      "GET /me": () => json(meOf("operator")),
      "GET /operator/catalog/queue": () => json(emptyQueue()),
    });
    renderUi(<OperatorCatalogPage />, { path: "/operatore/catalogo" });
    expect(await screen.findByRole("heading", { name: "Coda del catalogo" })).toBeInTheDocument();
    expect(await screen.findByText("La coda è vuota")).toBeInTheDocument();
  });

  it("renders all 6 sections and executes operator actions with confirmations", async () => {
    const user = userEvent.setup();
    const sent: Array<{ method: string; path: string; body: unknown }> = [];
    let currentQueue = fullQueue();

    stubQueue({
      "GET /me": () => json(meOf("operator")),
      "GET /operator/catalog/queue": () => json(currentQueue),
      "POST /operator/catalog/aliases": (init) => {
        const body = JSON.parse(String(init?.body));
        sent.push({ method: "POST", path: "/operator/catalog/aliases", body });
        currentQueue = { ...currentQueue, counts: { ...currentQueue.counts, aliasProposals: 0 }, aliasProposals: { total: 0, items: [] } };
        return json({ id: ID(90), aliasNormalized: body.alias, ingredient: { id: ID(20), name: "parmigiano reggiano" }, kind: body.kind, source: "operatore" }, 201);
      },
      [`POST /operator/catalog/ingredients/${ID(30)}/approve`]: (init) => {
        const body = JSON.parse(String(init?.body));
        sent.push({ method: "POST", path: `/operator/catalog/ingredients/${ID(30)}/approve`, body });
        currentQueue = { ...currentQueue, counts: { ...currentQueue.counts, pendingIngredients: 0 }, pendingIngredients: { total: 0, items: [] } };
        return json({ id: ID(30), name: body.canonicalName, pluralName: body.pluralName, baseDimension: body.baseDimension, department: body.department, parentId: null, acceptedByParent: false, allergens: null, mayContain: [], status: "approved" });
      },
      [`PUT /operator/catalog/corrections/${ID(40)}`]: (init) => {
        const body = JSON.parse(String(init?.body));
        sent.push({ method: "PUT", path: `/operator/catalog/corrections/${ID(40)}`, body });
        currentQueue = { ...currentQueue, counts: { ...currentQueue.counts, corrections: 0 }, corrections: { total: 0, items: [] } };
        return json({ id: ID(40), reviewStatus: "approved" });
      },
      [`PUT /operator/catalog/curated-lines/${ID(50)}/review`]: (init) => {
        const body = JSON.parse(String(init?.body));
        sent.push({ method: "PUT", path: `/operator/catalog/curated-lines/${ID(50)}/review`, body });
        currentQueue = { ...currentQueue, counts: { ...currentQueue.counts, curatedReviews: 0 }, curatedReviews: { total: 0, items: [] } };
        return json({ lineId: ID(50), recipeId: ID(12), ingredient: { id: ID(24), name: "guanciale" }, resolutionStatus: "confirmed" });
      },
    });

    renderUi(<OperatorCatalogPage />, { path: "/operatore/catalogo" });
    expect(await screen.findByText("zuchine bio")).toBeInTheDocument();
    expect(screen.getByText("Pasta alle zucchine")).toBeInTheDocument();
    expect(screen.getByText(/«parmiggiano» per parmigiano reggiano/)).toBeInTheDocument();
    expect(screen.getByText("fregola sarda")).toBeInTheDocument();
    expect(screen.getByText("2 cucchiai di olio di arachidi")).toBeInTheDocument();
    expect(screen.getByText("100 g di guanciale")).toBeInTheDocument();

    // 1. Promote alias proposal
    await user.click(screen.getByRole("button", { name: "Approva sinonimo" }));
    expect(await screen.findByText("Sinonimo «parmiggiano» promosso per «parmigiano reggiano».")).toBeInTheDocument();

    // 2. Approve pending ingredient
    await user.click(screen.getByRole("button", { name: "Approva…" }));
    await user.click(screen.getByRole("button", { name: "Pubblica nel catalogo" }));
    expect(await screen.findByText("Alimento «fregola sarda» approvato nel catalogo pubblico.")).toBeInTheDocument();

    // 3. Accept correction
    const corrSection = screen.getByRole("heading", { name: "Correzioni sulle ricette pubbliche" }).closest("section")!;
    await user.click(within(corrSection).getByRole("button", { name: "Accetta" }));
    expect(await screen.findByText(/Correzione accettata/)).toBeInTheDocument();

    // 4. Settle curated line review
    await user.click(screen.getByRole("button", { name: "Usa guanciale" }));
    expect(await screen.findByText("Riga «100 g di guanciale» confermata su «guanciale».")).toBeInTheDocument();

    expect(sent).toEqual([
      { method: "POST", path: "/operator/catalog/aliases", body: { alias: "parmiggiano", ingredientId: ID(20), kind: "sinonimo" } },
      { method: "POST", path: `/operator/catalog/ingredients/${ID(30)}/approve`, body: { canonicalName: "fregola sarda", pluralName: null, baseDimension: "mass", department: "dispensa", parentId: null } },
      { method: "PUT", path: `/operator/catalog/corrections/${ID(40)}`, body: { decision: "accept" } },
      { method: "PUT", path: `/operator/catalog/curated-lines/${ID(50)}/review`, body: { ingredientId: ID(24) } },
    ]);
  });

  it("dismisses a proposed synonym and undoes it from the message and from the dismissed list", async () => {
    const user = userEvent.setup();
    const sent: unknown[] = [];
    const proposal = fullQueue().aliasProposals.items[0]!;
    let dismissed = false;
    stubQueue({
      "GET /me": () => json(meOf("operator")),
      "GET /operator/catalog/queue": () =>
        json({
          ...emptyQueue(),
          counts: { ...emptyQueue().counts, aliasProposals: dismissed ? 0 : 1 },
          aliasProposals: dismissed ? { total: 0, items: [] } : { total: 1, items: [proposal] },
          dismissedAliases: dismissed
            ? { total: 1, items: [{ aliasNormalized: proposal.aliasNormalized, ingredient: proposal.ingredient, dismissedAt: "2026-12-21T12:00:00.000Z" }] }
            : { total: 0, items: [] },
        }),
      "PUT /operator/catalog/alias-proposals": (init) => {
        const body = JSON.parse(String(init?.body));
        sent.push(body);
        dismissed = body.decision === "dismiss";
        return json({ aliasNormalized: proposal.aliasNormalized, ingredient: proposal.ingredient, dismissed });
      },
    });
    renderUi(<OperatorCatalogPage />, { path: "/operatore/catalogo" });
    const pair = { aliasNormalized: "parmiggiano", ingredientId: ID(20) };

    await user.click(await screen.findByRole("button", { name: "Scarta «parmiggiano»" }));
    expect(await screen.findByRole("heading", { name: "Sinonimi scartati" })).toBeInTheDocument();
    expect(screen.queryByText("La coda è vuota")).not.toBeInTheDocument();
    const notice = screen.getByRole("status");
    expect(notice).toHaveTextContent("Sinonimo «parmiggiano» scartato per «parmigiano reggiano».");
    await user.click(within(notice).getByRole("button", { name: /^Annulla/ }));
    expect(await screen.findByText("Scarto annullato per «parmiggiano».")).toBeInTheDocument();

    await user.click(await screen.findByRole("button", { name: "Scarta «parmiggiano»" }));
    const list = (await screen.findByRole("heading", { name: "Sinonimi scartati" })).parentElement!;
    await user.click(within(list).getByRole("button", { name: /^Annulla/ }));
    expect(await screen.findByRole("button", { name: "Scarta «parmiggiano»" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Sinonimi scartati" })).not.toBeInTheDocument();
    expect(sent).toEqual(["dismiss", "restore", "dismiss", "restore"].map((decision) => ({ ...pair, decision })));
  });

  it("«Mostra altri» shows every section's rows past the first 25", async () => {
    const user = userEvent.setup();
    const full = fullQueue();
    const sections = ["unrecognized", "aliasProposals", "dismissedAliases", "pendingIngredients", "corrections", "curatedReviews", "products"] as const;
    const make = (n: number) => ({
      unrecognized: { ...full.unrecognized.items[0]!, normalizedName: `nome ${n}`, examples: [] },
      aliasProposals: { ...full.aliasProposals.items[0]!, aliasNormalized: `sinonimo ${n}` },
      dismissedAliases: { aliasNormalized: `scartato ${n}`, ingredient: { id: ID(20), name: "parmigiano reggiano" }, dismissedAt: "2026-12-21T12:00:00.000Z" },
      pendingIngredients: { ...full.pendingIngredients.items[0]!, id: ID(1000 + n) },
      corrections: { ...full.corrections.items[0]!, id: ID(2000 + n) },
      curatedReviews: { ...full.curatedReviews.items[0]!, lineId: ID(3000 + n) },
      products: { ...full.products.items[0]!, productId: ID(4000 + n), name: `prodotto ${n}` },
    });
    const rows = Array.from({ length: 30 }, (_, n) => make(n));
    stubQueue({
      "GET /me": () => json(meOf("operator")),
      "GET /operator/catalog/queue": (_init, url) => {
        const params = new URL(url!, "http://localhost").searchParams;
        const page = Object.fromEntries(sections.map((k) => [k, { total: 30, items: rows.map((r) => r[k]).slice(0, Number(params.get(k) ?? 25)) }]));
        return json({ counts: { unrecognized: 30, aliasProposals: 30, pendingIngredients: 30, corrections: 30, curatedReviews: 30, products: 30 }, ...page });
      },
    });
    renderUi(<OperatorCatalogPage />, { path: "/operatore/catalogo" });
    expect(await screen.findByText("nome 24")).toBeInTheDocument();
    expect(screen.queryByText("nome 25")).not.toBeInTheDocument();
    for (const what of ["nomi non riconosciuti", "sinonimi proposti", "sinonimi scartati", "alimenti in attesa", "correzioni", "righe curate", "prodotti da abbinare"]) {
      await user.click(await screen.findByRole("button", { name: `Mostra altri ${what}` }));
      await waitFor(() => expect(screen.queryByRole("button", { name: `Mostra altri ${what}` })).not.toBeInTheDocument());
    }
    expect(screen.getByText("nome 29")).toBeInTheDocument();
    expect(screen.getByText(/«sinonimo 29»/)).toBeInTheDocument();
    expect(screen.getByText(/«scartato 29»/)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Accetta" })).toHaveLength(30);
    expect(screen.getByText("prodotto 29")).toBeInTheDocument();
  }, 20_000);

  it("a product in doubt: why each food is only proposed, one of them, another food or none", async () => {
    const user = userEvent.setup();
    const sent: unknown[] = [];
    stubQueue({
      "GET /me": () => json(meOf("operator")),
      "GET /operator/catalog/queue": () => json(fullQueue()),
      "GET /ingredients": () => json({ items: [{ id: ID(27), name: "sugo pronto", pluralName: null }] }),
      [`PUT /operator/catalog/products/${ID(60)}/match`]: (init) => {
        const body = JSON.parse(String(init?.body));
        sent.push(body);
        return json({ productId: ID(60), ingredient: null });
      },
    });
    renderUi(<OperatorCatalogPage />, { path: "/operatore/catalogo" });
    const section = within((await screen.findByRole("heading", { name: "Prodotti da abbinare" })).closest("section")!);
    expect(section.getByText("Passata rustica di prova")).toBeInTheDocument();
    expect(section.getByText(/Marca Prova · 700 g · in/)).toHaveTextContent("in 2 negozi");
    expect(section.getByText("«passata di pomodoro»: il nome dice anche altro")).toBeInTheDocument();
    expect(section.getByText("«polpa di pomodoro»: il nome è solo simile")).toBeInTheDocument();
    expect(section.getByText("«sugo di pomodoro»: chi ha caricato il prodotto non ha detto la marca")).toBeInTheDocument();

    await user.click(section.getByRole("button", { name: "Usa passata di pomodoro" }));
    expect(await screen.findByText("Prodotto «Passata rustica di prova» abbinato a «passata di pomodoro».")).toBeInTheDocument();
    await user.click(section.getByRole("button", { name: "Nessuno di questi" }));
    expect(await screen.findByText("Prodotto «Passata rustica di prova» lasciato senza alimento.")).toBeInTheDocument();
    await user.click(section.getByRole("button", { name: "Scegli un altro alimento" }));
    expect(section.getByRole("combobox", { name: /Alimento per «Passata rustica di prova»/ })).toBeInTheDocument();
    expect(section.getByRole("button", { name: "Abbina" })).toBeDisabled();
    expect(sent).toEqual([{ ingredientId: ID(25) }, { ingredientId: null }]);
  });

  it("the products linked from their name: closed, searched, and corrected in place, even with an empty queue", async () => {
    const user = userEvent.setup();
    const sent: unknown[] = [];
    const asked: string[] = [];
    let items = Array.from({ length: 30 }, (_, n) => ({
      productId: ID(6000 + n),
      name: `Farina di prova ${n}`,
      brand: n === 0 ? "Marca Prova" : null,
      packageLabel: "1 kg",
      stores: 1,
      ingredient: { id: ID(28), name: "farina 00" },
    }));
    const settle = (n: number): Record<string, Handler> => ({
      [`PUT /operator/catalog/products/${ID(6000 + n)}/match`]: (init) => {
        const body = JSON.parse(String(init?.body));
        sent.push(body);
        items = items.filter((i) => i.productId !== ID(6000 + n));
        return json({ productId: ID(6000 + n), ingredient: null });
      },
    });
    stubQueue({
      "GET /me": () => json(meOf("operator")),
      "GET /operator/catalog/queue": () => json(emptyQueue()),
      "GET /ingredients/suggest": () => json({ items: [{ id: ID(28), name: "farina 00", pluralName: null }, { id: ID(29), name: "farina 0", pluralName: null }] }),
      "GET /operator/catalog/product-links": (_init, url) => {
        const params = new URL(url, "http://prova").searchParams;
        asked.push(String(params));
        const found = items.filter((i) => i.name.includes(params.get("q") ?? ""));
        return json({ total: found.length, items: found.slice(0, Number(params.get("limit"))) });
      },
      ...settle(0),
      ...settle(1),
    });
    renderUi(<OperatorCatalogPage />, { path: "/operatore/catalogo" });
    expect(await screen.findByText("La coda è vuota")).toBeInTheDocument();
    const box = within(screen.getByText("Abbinati dal nome").closest("details")!);
    expect(asked).toEqual([]);

    await user.click(screen.getByText("Abbinati dal nome"));
    const first = within((await box.findByText("Farina di prova 0")).closest("li")!);
    expect(first.getByText(/Marca Prova · 1 kg · in/)).toHaveTextContent("in 1 negozio");
    expect(first.getByText("Abbinato a «farina 00».")).toBeInTheDocument();
    expect(box.queryByText("Farina di prova 29")).not.toBeInTheDocument();
    await user.click(box.getByRole("button", { name: "Mostra altri prodotti abbinati" }));
    expect(await box.findByText("Farina di prova 29")).toBeInTheDocument();

    await user.click(first.getByRole("button", { name: "Nessuno di questi" }));
    const outcome = await box.findByText("Prodotto «Farina di prova 0» lasciato senza alimento.");
    await waitFor(() => expect(box.queryByText("Farina di prova 0")).not.toBeInTheDocument());
    // Where the row was, with the focus.
    expect(outcome.closest("li")!.nextElementSibling).toHaveTextContent("Farina di prova 1");
    expect(outcome.closest("[role=status]")).toHaveFocus();

    const second = within(box.getByText("Farina di prova 1").closest("li")!);
    await user.click(second.getByRole("button", { name: "Scegli un altro alimento" }));
    await user.type(second.getByRole("combobox", { name: /Alimento per «Farina di prova 1»/ }), "farina");
    // The food it has is not another one.
    await user.click(await screen.findByRole("option", { name: /farina 0$/ }));
    expect(screen.queryByRole("option", { name: "farina 00" })).not.toBeInTheDocument();
    await user.click(second.getByRole("button", { name: "Abbina" }));
    expect(await box.findByText("Prodotto «Farina di prova 1» abbinato a «farina 0».")).toBeInTheDocument();
    expect(sent).toEqual([{ ingredientId: null, expectedIngredientId: ID(28) }, { ingredientId: ID(29), expectedIngredientId: ID(28) }]);

    await user.type(box.getByRole("searchbox", { name: "Cerca un prodotto, una marca o un alimento" }), "prova 29");
    await waitFor(() => expect(box.queryByText("Farina di prova 2")).not.toBeInTheDocument());
    expect(box.getByText("Farina di prova 29")).toBeInTheDocument();
    expect(asked.at(-1)).toBe("q=prova+29&limit=25");
  });

  it("a link that changed in the meantime says so, and «Ricarica» reads the list again", async () => {
    const user = userEvent.setup();
    let food = "farina 00";
    stubQueue({
      "GET /me": () => json(meOf("operator")),
      "GET /operator/catalog/queue": () => json(emptyQueue()),
      "GET /operator/catalog/product-links": () =>
        json({ total: 1, items: [{ productId: ID(60), name: "Farina di prova", brand: null, packageLabel: "1 kg", stores: 1, ingredient: { id: ID(28), name: food } }] }),
      [`PUT /operator/catalog/products/${ID(60)}/match`]: () => {
        food = "farina 0";
        return json({ error: { code: "VERSION_CONFLICT", message: "L'abbinamento di questo prodotto è cambiato nel frattempo. Ricarica l'elenco.", fieldErrors: {}, retryable: true, requestId: "r" } }, 409);
      },
    });
    renderUi(<OperatorCatalogPage />, { path: "/operatore/catalogo" });
    await user.click(await screen.findByText("Abbinati dal nome"));
    await user.click(await screen.findByRole("button", { name: "Nessuno di questi" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("è cambiato nel frattempo");
    await user.click(screen.getByRole("button", { name: "Ricarica" }));
    expect(await screen.findByText("Abbinato a «farina 0».")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows an error alert when an operator action fails", async () => {
    const user = userEvent.setup();
    stubQueue({
      "GET /me": () => json(meOf("operator")),
      "GET /operator/catalog/queue": () => json(fullQueue()),
      [`PUT /operator/catalog/corrections/${ID(40)}`]: () => apiError(409, "VERSION_CONFLICT", "Questa proposta è già stata gestita."),
    });
    renderUi(<OperatorCatalogPage />, { path: "/operatore/catalogo" });
    const corrSection = (await screen.findByRole("heading", { name: "Correzioni sulle ricette pubbliche" })).closest("section")!;
    await user.click(within(corrSection).getByRole("button", { name: "Respingi" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Questa proposta è già stata gestita.");
    expect(screen.queryByRole("button", { name: "Ricarica" })).not.toBeInTheDocument();
  });

  it("«Ricarica» when someone else settled the row: the queue is read again", async () => {
    const user = userEvent.setup();
    let settled = false;
    stubQueue({
      "GET /me": () => json(meOf("operator")),
      "GET /operator/catalog/queue": () => json(settled ? emptyQueue() : fullQueue()),
      [`PUT /operator/catalog/corrections/${ID(40)}`]: () => {
        settled = true;
        return json({ error: { code: "VERSION_CONFLICT", message: "Qualcuno l'ha già sistemata: ricarica.", fieldErrors: {}, retryable: true, requestId: "r" } }, 409);
      },
    });
    renderUi(<OperatorCatalogPage />, { path: "/operatore/catalogo" });
    const corrSection = (await screen.findByRole("heading", { name: "Correzioni sulle ricette pubbliche" })).closest("section")!;
    await user.click(within(corrSection).getByRole("button", { name: "Respingi" }));
    expect(await within(corrSection).findByRole("alert")).toHaveTextContent("già sistemata");
    await user.click(within(corrSection).getByRole("button", { name: "Ricarica" }));
    expect(await screen.findByText("La coda è vuota")).toBeInTheDocument();
  });
});

describe("SettingsPage operator link", () => {
  it("shows «Coda del catalogo» link only to operators", async () => {
    const meta = { demoMode: false, auth: { enabled: true, name: "PocketID" } };
    stubApi({
      "GET /meta": () => json(meta),
      "GET /me": () => json(meOf("account")),
      "GET /me/dietary": () => json({ allergens: [], avoidedIngredients: [] }),
    });
    const first = renderUi(<SettingsPage />, { path: "/impostazioni" });
    await waitFor(() => expect(screen.getByRole("heading", { name: "Allergie e cibi che non mangi" })).toBeInTheDocument());
    expect(screen.queryByRole("link", { name: "Coda del catalogo" })).not.toBeInTheDocument();
    first.unmount();

    stubApi({
      "GET /meta": () => json(meta),
      "GET /me": () => json(meOf("operator")),
      "GET /me/dietary": () => json({ allergens: [], avoidedIngredients: [] }),
    });
    renderUi(<SettingsPage />, { path: "/impostazioni" });
    const link = await screen.findByRole("link", { name: "Coda del catalogo" });
    expect(link).toHaveAttribute("href", "/operatore/catalogo");
  });

  it("a merged proposal: the outcome takes its place in the queue, even when the queue is left empty", async () => {
    const user = userEvent.setup();
    let merged = false;
    const target = { id: ID(40), name: "fregola" };
    const facts = { aliases: 0, conversions: 0, products: 0, lots: 0, staples: 0, roomItems: 0, children: 0, redirects: 0 };
    const outcome = {
      source: { id: ID(30), name: "fregola sarda", kind: "proposal", baseDimension: "mass" },
      target: { ...target, kind: "public", baseDimension: "mass" },
      moved: facts,
      left: facts,
      conversionConflicts: [],
      recipeLines: 0,
      addedAllergens: [],
      addedMayContain: [],
      targetAllergens: [],
      targetMayContain: [],
      warnings: [],
    };
    const queue = emptyQueue();
    stubQueue({
      "GET /me": () => json(meOf("operator")),
      "GET /operator/catalog/queue": () =>
        json(merged ? queue : { ...queue, counts: { ...queue.counts, pendingIngredients: 1 }, pendingIngredients: fullQueue().pendingIngredients }),
      "GET /ingredients/suggest": () => json({ items: [target] }),
      "GET /operator/catalog/merges/preview": () => json({ allowed: true, outcome, fingerprint: "a".repeat(64) }),
      "POST /operator/catalog/merges": () => {
        merged = true;
        return json({ mergeId: ID(50), outcome }, 201);
      },
    });
    renderUi(<OperatorCatalogPage />);
    const open = { name: "Unisci «fregola sarda» a un altro alimento" };
    await user.click(await screen.findByRole("button", open));
    const pick = { name: "Alimento da tenere al posto di «fregola sarda»" };
    expect(screen.getByRole("combobox", pick)).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Annulla" }));
    expect(screen.getByRole("button", open)).toHaveFocus();

    await user.click(screen.getByRole("button", open));
    await user.type(screen.getByRole("combobox", pick), "freg");
    await user.click(await screen.findByRole("option", { name: "fregola" }));
    expect(screen.getByRole("group", { name: "Unisci «fregola sarda» a «fregola»" })).toHaveFocus();
    await user.click(await screen.findByRole("button", { name: "Unisci a «fregola»" }));
    const section = screen.getByRole("region", { name: "Alimenti in attesa" });
    expect(await within(section).findByText("Nessun alimento in attesa di approvazione.")).toBeInTheDocument();
    const said = within(section).getByRole("status");
    expect(said).toHaveTextContent("«fregola sarda» unito a «fregola»");
    expect(said).toHaveFocus();
    await user.click(within(said).getByRole("button", { name: "Chiudi" }));
    // The sections go away, with the title that had taken the focus.
    const emptied = await screen.findByText("La coda è vuota");
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toContainElement(emptied);
  });
});
