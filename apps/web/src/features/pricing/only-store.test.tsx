import { type Me, type RecipeDetail, SALES_CONTEXTS_MAX, type SalesContext } from "@boh/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { routes } from "../../app/router.tsx";
import { readPreference, writePreference } from "../../lib/preferences.ts";
import { apiError, json, renderRoutes, stubApi } from "../../test-utils.tsx";
import { ContextFilters, type FilterId } from "../decide/ContextEditor.tsx";
import { onlyPricedStore } from "./labels.ts";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const LAZY = { timeout: 8000 };
const HINT = /è l'unico negozio con i prezzi/;

const ME: Me = {
  principalId: id(5),
  kind: "account",
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  account: { provider: "pocketid", email: "persona@example.com" },
  preferences: { locale: "it-IT", theme: "system", version: 0 },
  personalVoice: false,
};

const store = (n: number, storeName: string, pricedProducts: number): SalesContext => ({
  id: id(n),
  providerId: id(90),
  storeId: id(n + 100),
  retailerId: null, retailerName: null,
  storeName,
  address: null,
  city: null,
  postalCode: null,
  area: null,
  channel: "physical",
  fulfillment: "in_store",
  currency: "EUR",
  scope: "public",
  dataMode: "provider",
  osmId: null,
  coverage: { pricedProducts, lastObservedAt: null },
});
const PRICED = store(10, "Bottega Finta", 12);
const EMPTY = store(11, "Emporio Vuoto", 0);
const SECOND = store(12, "Mercato Inventato", 3);

const versionRef = { id: id(2), revision: 1, createdAt: "2026-12-18T10:00:00.000Z" };
const recipe = {
  id: id(1),
  slug: "pane",
  title: "Pane",
  description: null,
  visibility: "public",
  status: "ready",
  isOwn: false,
  isFavorite: false,
  attribution: { sourceKey: "own", sourceName: "Boh, fame.", author: null, url: null },
  imageUrl: null,
  imageAlt: null,
  categories: ["pane_lievitati"],
  difficulty: "easy",
  times: { prepMinutes: null, cookMinutes: null, restMinutes: null, activeMinutes: null, totalMinutes: null, totalIsDerived: false },
  yield: { raw: "4 persone", kind: "servings", value: "4" },
  version: 0,
  currentVersion: versionRef,
  shownVersion: versionRef,
  versions: [versionRef],
  occasions: [],
  attributes: [],
  ingredients: [],
  steps: [],
  dietary: null,
  capabilities: { canEdit: false, canScale: true, canShowInstructions: true, canShowImage: false, canEstimateCost: true },
} as unknown as RecipeDetail;

/** The recipe page with these stores; `quoted` collects the store of every estimate asked for. */
async function openCost(items: SalesContext[]) {
  const quoted = stubStores(items);
  renderRoutes(routes, `/ricette/${id(1)}/pane`);
  const panel = await screen.findByRole("region", { name: "Costo" }, LAZY);
  // With a store in use the picker is behind «Cambia», in a window; without one it is in the box.
  const trigger = () => {
    const dialog = screen.queryByRole("dialog");
    if (dialog) return within(dialog).getByRole("button", { name: /Negozio/ });
    const change = within(panel).queryByRole("button", { name: "Cambia" });
    if (change) {
      fireEvent.click(change);
      return within(screen.getByRole("dialog")).getByRole("button", { name: /Negozio/ });
    }
    return within(panel).getByRole("button", { name: /Negozio/ });
  };
  return { panel, quoted, trigger };
}

function stubStores(items: SalesContext[]) {
  const quoted: string[] = [];
  stubApi({
    "GET /meta": () => json({ name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } }),
    "GET /me": () => json(ME),
    [`GET /recipes/${id(1)}`]: () => json(recipe),
    "GET /sales-contexts": () => json({ items }),
    "GET /pantries": () => json([]),
    "GET /houses": () => json([]),
    "GET /shopping-lists": () => json({ items: [] }),
    "POST /sessions/guest": () => json(ME),
    "POST /quotes": (init) => {
      quoted.push((JSON.parse(String(init?.body)) as { salesContextId: string }).salesContextId);
      return apiError(422, "VALIDATION_FAILED");
    },
  });
  return quoted;
}

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe("onlyPricedStore", () => {
  it("is the one store with prices, and nothing with none or several", () => {
    expect(onlyPricedStore([EMPTY, PRICED])).toBe(PRICED);
    expect(onlyPricedStore([EMPTY])).toBeNull();
    expect(onlyPricedStore([PRICED, SECOND])).toBeNull();
    expect(onlyPricedStore([])).toBeNull();
  });

  it("is nothing when the list may be cut: another store with prices could be missing", () => {
    const rest = Array.from({ length: SALES_CONTEXTS_MAX - 2 }, (_, i) => store(200 + i, `Emporio ${i}`, 0));
    expect(onlyPricedStore([PRICED, ...rest])).toBe(PRICED);
    expect(onlyPricedStore([PRICED, EMPTY, ...rest])).toBeNull();
  });
});

describe("the store in «Costo»", { timeout: 20_000 }, () => {
  it("is the only one with prices when none was ever chosen: it says so and saves nothing", async () => {
    const { panel, quoted, trigger } = await openCost([EMPTY, PRICED]);
    expect(await within(panel).findByText(HINT, {}, LAZY)).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "Cambia" })).toBeInTheDocument();
    expect(trigger()).toHaveTextContent("Bottega Finta");
    await waitFor(() => expect(quoted).toContain(PRICED.id), LAZY);
    expect(readPreference("salesContextId")).toBeNull();
  });

  it("can be changed to none, and stays none", async () => {
    const user = userEvent.setup();
    const { panel, trigger } = await openCost([PRICED]);
    await within(panel).findByText(HINT, {}, LAZY);
    await user.click(trigger());
    await user.click(await screen.findByRole("option", { name: "Scegli un negozio…" }));
    await waitFor(() => expect(trigger()).toHaveTextContent("Scegli un negozio…"));
    expect(within(panel).queryByText(HINT)).not.toBeInTheDocument();
    expect(readPreference("salesContextId")).toBe("");
  });

  it("is not guessed after «none»", async () => {
    writePreference("salesContextId", "");
    const none = await openCost([PRICED]);
    await waitFor(() => expect(none.trigger()).toBeEnabled());
    expect(none.trigger()).toHaveTextContent("Scegli un negozio…");
    expect(none.quoted).toEqual([]);
  });

  it("is none, not another one, when the chosen store is gone", async () => {
    writePreference("salesContextId", id(77));
    const gone = await openCost([PRICED]);
    await waitFor(() => expect(readPreference("salesContextId")).toBe(""), LAZY);
    expect(gone.trigger()).toHaveTextContent("Scegli un negozio…");
    expect(gone.quoted).toEqual([]);
  });

  it("is not guessed with two stores that have prices", async () => {
    const user = userEvent.setup();
    const two = await openCost([PRICED, SECOND]);
    await user.click(two.trigger());
    // Both are listed, so the stores have been read and still none is in use.
    expect(await screen.findByRole("option", { name: "Mercato Inventato" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Scegli un negozio…" })).toHaveAttribute("aria-selected", "true");
    expect(two.quoted).toEqual([]);
  });
});

describe("the same store on the other screens", { timeout: 20_000 }, () => {
  it("is in use for whoever reads the places, and «Nessuno» in the filters can be picked", async () => {
    stubStores([EMPTY, PRICED]);
    const user = userEvent.setup();
    renderRoutes([{ path: "/", element: <Filters /> }], "/");
    const filter = await screen.findByRole("button", { name: /^Negozio/ }, LAZY);
    await waitFor(() => expect(filter).toHaveTextContent("Bottega Finta"), LAZY);
    await user.click(filter);
    expect(await screen.findByText(HINT)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Prezzi di/ }));
    await user.click(await screen.findByRole("option", { name: "Nessuno: niente costi" }));
    await waitFor(() => expect(readPreference("salesContextId")).toBe(""));
    expect(screen.queryByText(HINT)).not.toBeInTheDocument();
  });
});

function Filters() {
  const [open, setOpen] = useState<FilterId | null>(null);
  return <ContextFilters open={open} onOpenChange={setOpen} />;
}
