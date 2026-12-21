import type { Me, OperatorCatalogQueue } from "@boh/contracts";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingsPage } from "../settings/SettingsPage.tsx";
import { apiError, json, renderUi, stubApi } from "../../test-utils.tsx";
import { OperatorCatalogPage } from "./OperatorCatalogPage.tsx";

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const meOf = (kind: Me["kind"]): Me => ({
  principalId: ID(1),
  kind,
  expiresAt: "2027-01-01T00:00:00.000Z",
  account: kind === "guest" ? null : { provider: "pocketid", email: "bianca@example.com" },
  preferences: { locale: "it-IT", theme: "system", version: 1 },
});

const emptyQueue = (): OperatorCatalogQueue => ({
  counts: { unrecognized: 0, aliasProposals: 0, pendingIngredients: 0, corrections: 0, curatedReviews: 0 },
  unrecognized: { total: 0, items: [] },
  aliasProposals: { total: 0, items: [] },
  pendingIngredients: { total: 0, items: [] },
  corrections: { total: 0, items: [] },
  curatedReviews: { total: 0, items: [] },
});

const fullQueue = (): OperatorCatalogQueue => ({
  counts: { unrecognized: 1, aliasProposals: 1, pendingIngredients: 1, corrections: 1, curatedReviews: 1 },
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
});

afterEach(() => vi.unstubAllGlobals());

describe("OperatorCatalogPage (step 9a)", () => {
  it("blocks normal accounts and guests without calling GET /operator/catalog/queue", async () => {
    for (const kind of ["account", "guest"] as const) {
      const fetchMock = stubApi({
        "GET /me": () => json(meOf(kind)),
      });
      const { unmount } = renderUi(<OperatorCatalogPage />, { path: "/operatore/catalogo" });
      expect(await screen.findByRole("heading", { name: "Area riservata" })).toBeInTheDocument();
      const calledQueue = fetchMock.mock.calls.some(([url]) => String(url).includes("/operator/catalog/queue"));
      expect(calledQueue).toBe(false);
      unmount();
    }
  });

  it("shows empty state when all 5 sections are empty", async () => {
    stubApi({
      "GET /me": () => json(meOf("operator")),
      "GET /operator/catalog/queue": () => json(emptyQueue()),
    });
    renderUi(<OperatorCatalogPage />, { path: "/operatore/catalogo" });
    expect(await screen.findByRole("heading", { name: "Coda del catalogo" })).toBeInTheDocument();
    expect(await screen.findByText("La coda è vuota")).toBeInTheDocument();
  });

  it("renders all 5 sections and executes operator actions with confirmations", async () => {
    const user = userEvent.setup();
    const sent: Array<{ method: string; path: string; body: unknown }> = [];
    let currentQueue = fullQueue();

    stubApi({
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
    expect(screen.getByText(/«parmiggiano» → parmigiano reggiano/)).toBeInTheDocument();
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

  it("shows an error alert when an operator action fails", async () => {
    const user = userEvent.setup();
    stubApi({
      "GET /me": () => json(meOf("operator")),
      "GET /operator/catalog/queue": () => json(fullQueue()),
      [`PUT /operator/catalog/corrections/${ID(40)}`]: () => apiError(409, "VERSION_CONFLICT", "Questa proposta è già stata gestita."),
    });
    renderUi(<OperatorCatalogPage />, { path: "/operatore/catalogo" });
    const corrSection = (await screen.findByRole("heading", { name: "Correzioni sulle ricette pubbliche" })).closest("section")!;
    await user.click(within(corrSection).getByRole("button", { name: "Respingi" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Questa proposta è già stata gestita.");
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
});
