import type { PantryDetail, PantryLot, PantryOutlook } from "@boh/contracts";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { json, renderRoutes, stubApi } from "../../test-utils.tsx";

const PANTRY = "11111111-1111-4111-8111-111111111111";
const MILK = "22222222-2222-4222-8222-222222222222";
const CHICKEN = "33333333-3333-4333-8333-333333333333";
const NOW = "2026-12-21T10:00:00.000Z";

const meta = {
  name: "Boh, fame.",
  demoMode: false,
  engineVersion: "2",
  apiVersion: "v1",
  auth: { enabled: true, name: "PocketID" },
};
const me = {
  principalId: "99999999-9999-4999-8999-999999999999",
  kind: "account",
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  account: { provider: "pocketid", email: null },
  preferences: { locale: "it-IT", theme: "system", version: 0 },
};

const makeLot = (id: string, ingredientId: string, name: string, over: Partial<PantryLot> = {}): PantryLot => ({
  id,
  ingredient: { id: ingredientId, name },
  quantityState: "known",
  quantity: { value: "1", unit: "l" },
  storage: "fridge",
  openedOn: null,
  expiresOn: null,
  expirySource: null,
  packageQuantity: null,
  expired: false,
  note: null, declaredAllergens: null, allergensAttribution: null,
  lastEvent: null,
  version: 0,
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});

const makePantry = (lots: PantryLot[]): PantryDetail => ({
  id: PANTRY,
  name: "Casa",
  owner: { kind: "me" },
  canDelete: true,
  version: 1,
  createdAt: NOW,
  updatedAt: NOW,
  lots,
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Frigo passo 4: luogo, «L'ho aperto», «Ancora buono» e «Da usare presto»", () => {
  it("shows proposed storage and expiry date with «Va bene» on add; leaves expiresOn null if not confirmed", async () => {
    const user = userEvent.setup();
    let current = makePantry([]);
    const postedLots: Array<Record<string, unknown>> = [];
    let outlookReads = 0;

    stubApi({
      "GET /meta": () => json(meta),
      "GET /me": () => json(me),
      "GET /pantries": () => json({ items: [] }),
      "GET /houses": () => json({ items: [], maxHouses: 5 }),
      "GET /sales-contexts": () => json({ items: [] }),
      "GET /ingredients/basics": () => json({ items: [] }),
      [`GET /pantries/${PANTRY}`]: () => json(current),
      [`GET /pantries/${PANTRY}/outlook`]: () => {
        outlookReads++;
        return json({ pantryId: PANTRY, staples: [], restock: [], expiring: [] });
      },
      "GET /ingredients/suggest": () => json({ items: [{ id: MILK, name: "latte intero", dimension: "volume" }] }),
      [`POST /pantries/${PANTRY}/expiry-suggestions`]: () =>
        json({
          today: "2026-12-21",
          items: [{ ingredientId: MILK, lotId: null, action: "add", storage: "fridge", suggestedExpiresOn: "2026-12-26" }],
        }),
      [`POST /pantries/${PANTRY}/lots`]: (init) => {
        const b = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        postedLots.push(b);
        current = makePantry([
          ...current.lots,
          makeLot("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", MILK, "latte intero", {
            storage: (b.storage as PantryLot["storage"]) ?? null,
            expiresOn: (b.expiresOn as string | null) ?? null,
            expirySource: (b.expirySource as PantryLot["expirySource"]) ?? null,
          }),
        ]);
        return json(current, 201);
      },
    });

    renderRoutes(routes, `/dispense/${PANTRY}`);
    const form = await screen.findByRole("form", { name: "Aggiungi un ingrediente" });

    // Pick latte intero -> Frigo pre-selected, proposed date shown with «Va bene»
    await user.type(within(form).getByRole("combobox", { name: "Aggiungi un ingrediente" }), "latte");
    await user.click(await screen.findByRole("option", { name: /latte intero/i }));

    expect(await within(form).findByRole("button", { name: "Va bene" })).toBeVisible();
    expect(within(form).getByRole("button", { name: "Frigo" })).toHaveAttribute("aria-pressed", "true");

    // Submit WITHOUT clicking «Va bene» -> expiresOn must remain null
    await user.type(within(form).getByLabelText("Quantità"), "1");
    await user.click(within(form).getByRole("button", { name: "Aggiungi latte intero" }));

    await waitFor(() => expect(postedLots).toHaveLength(1));
    expect(postedLots[0]).toMatchObject({ storage: "fridge", expiresOn: null });
    expect(postedLots[0]!.expirySource).toBeUndefined();
    await waitFor(() => expect(outlookReads).toBeGreaterThan(1));

    // Pick again and tap «Va bene» -> submits with expirySource: "suggested"
    await user.type(within(form).getByRole("combobox", { name: "Aggiungi un ingrediente" }), "latte");
    await user.click(await screen.findByRole("option", { name: /latte intero/i }));
    await user.click(await within(form).findByRole("button", { name: "Va bene" }));
    await user.type(within(form).getByLabelText("Quantità"), "1");
    await user.click(within(form).getByRole("button", { name: "Aggiungi latte intero" }));

    await waitFor(() => expect(postedLots).toHaveLength(2));
    expect(postedLots[1]).toMatchObject({ storage: "fridge", expiresOn: "2026-12-26", expirySource: "suggested" });
  });

  it("supports «L'ho aperto» with proposed open date and «Da usare presto» + «Ancora buono» on expired lots", async () => {
    // «Ieri» needs a clock; real timers still drive the page.
    vi.setSystemTime(new Date(NOW));
    const user = userEvent.setup();
    const milkLot = makeLot("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", MILK, "latte intero", {
      storage: "fridge",
      expiresOn: "2026-12-28",
      expirySource: "user",
    });
    const expiredChicken = makeLot("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", CHICKEN, "petto di pollo", {
      quantity: { value: "300", unit: "g" },
      storage: "fridge",
      expiresOn: "2026-12-20",
      expirySource: "user",
      expired: true,
    });
    let current = makePantry([milkLot, expiredChicken]);
    const outlook: PantryOutlook = {
      pantryId: PANTRY,
      staples: [],
      restock: [],
      expiring: [
        {
          lotId: expiredChicken.id,
          ingredient: { id: CHICKEN, name: "petto di pollo" },
          quantityState: "known",
          quantity: { value: "300", unit: "g" },
          storage: "fridge",
          openedOn: null,
          expiresOn: "2026-12-20",
          expirySource: "user",
          status: "expired",
          daysLeft: -1,
        },
      ],
    };
    const openCalls: Array<Record<string, unknown>> = [];

    stubApi({
      "GET /meta": () => json(meta),
      "GET /me": () => json(me),
      "GET /pantries": () => json({ items: [] }),
      "GET /houses": () => json({ items: [], maxHouses: 5 }),
      "GET /sales-contexts": () => json({ items: [] }),
      "GET /ingredients/basics": () => json({ items: [] }),
      [`GET /pantries/${PANTRY}`]: () => json(current),
      [`GET /pantries/${PANTRY}/outlook`]: () => json(outlook),
      [`POST /pantries/${PANTRY}/expiry-suggestions`]: () =>
        json({
          today: "2026-12-21",
          items: [{ ingredientId: MILK, lotId: milkLot.id, action: "open", storage: "fridge", suggestedExpiresOn: "2026-12-24" }],
        }),
      [`POST /pantries/${PANTRY}/lots/${milkLot.id}/open`]: (init) => {
        const b = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        openCalls.push(b);
        current = makePantry([
          { ...milkLot, openedOn: "2026-12-21", expiresOn: (b.expiresOn as string) ?? milkLot.expiresOn, expirySource: "suggested", version: 1 },
          expiredChicken,
        ]);
        return json(current);
      },
    });

    renderRoutes(routes, `/dispense/${PANTRY}`);

    // «Da usare presto» comes first, with the expired chicken
    const expiringSection = await screen.findByRole("region", { name: "Da usare presto 1" });
    expect(within(expiringSection).getByText("Petto di pollo")).toBeVisible();
    expect(within(expiringSection).getByText("Scadeva ieri")).toBeVisible();

    // An expired lot opens on «Ancora buono», which a good one doesn't have
    await user.click(screen.getByRole("button", { name: "Correggi petto di pollo" }));
    expect(screen.getByRole("form", { name: "Ancora buono: petto di pollo" })).toBeVisible();

    // Open latte intero -> accepts proposed open date -> submits
    await user.click(screen.getByRole("button", { name: "Correggi latte intero" }));
    expect(screen.queryByRole("button", { name: "Ancora buono" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "L'ho aperto" }));
    const openForm = await screen.findByRole("form", { name: "Segna aperto latte intero" });
    await user.click(await within(openForm).findByRole("button", { name: "Va bene" }));
    expect(within(openForm).getByRole("button", { name: "Togli la data" })).toBeVisible();
    await user.click(within(openForm).getByRole("button", { name: "Freezer" }));
    expect(within(openForm).queryByRole("button", { name: "Togli la data" })).not.toBeInTheDocument();
    await user.click(within(openForm).getByRole("button", { name: "Frigo" }));
    await user.click(await within(openForm).findByRole("button", { name: "Va bene" }));
    await user.click(within(openForm).getByRole("button", { name: "Segna aperto" }));

    await waitFor(() => expect(openCalls).toHaveLength(1));
    expect(openCalls[0]).toMatchObject({ expectedVersion: 0, storage: "fridge", expiresOn: "2026-12-24", expirySource: "suggested" });
    expect(await screen.findAllByText(/Hai segnato aperto: latte intero/)).toHaveLength(2);
  });

  it("«Correggi»: changing place again drops the date accepted for the other place", async () => {
    const user = userEvent.setup();
    const milk = makeLot("a4a4a4a4-a4a4-4a4a-8a4a-a4a4a4a4a4a4", MILK, "latte intero", { expiresOn: "2099-01-10", expirySource: "user" });
    const patches: Array<Record<string, unknown>> = [];
    stubApi({
      "GET /meta": () => json(meta),
      "GET /me": () => json(me),
      "GET /pantries": () => json({ items: [] }),
      "GET /houses": () => json({ items: [], maxHouses: 5 }),
      "GET /sales-contexts": () => json({ items: [] }),
      "GET /ingredients/basics": () => json({ items: [] }),
      [`GET /pantries/${PANTRY}`]: () => json(makePantry([milk])),
      [`GET /pantries/${PANTRY}/outlook`]: () => json({ pantryId: PANTRY, staples: [], restock: [], expiring: [] }),
      [`POST /pantries/${PANTRY}/expiry-suggestions`]: () =>
        json({ today: "2098-12-21", items: [{ ingredientId: MILK, lotId: milk.id, action: "to_freezer", storage: "freezer", suggestedExpiresOn: "2099-03-21" }] }),
      [`PATCH /pantries/${PANTRY}/lots/${milk.id}`]: (init) => {
        patches.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        return json(makePantry([milk]));
      },
    });
    renderRoutes(routes, `/dispense/${PANTRY}`);

    await user.click(await screen.findByRole("button", { name: /^Correggi/ }));
    const form = await screen.findByRole("form", { name: /latte intero/i });
    await user.click(within(form).getByRole("button", { name: "Freezer" }));
    await user.click(await within(form).findByRole("button", { name: "Va bene" }));
    await user.click(within(form).getByRole("button", { name: "Frigo" }));
    await user.click(within(form).getByRole("button", { name: "Salva" }));

    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toMatchObject({ storage: "fridge", expiresOn: "2099-01-10", expirySource: "user" });
  });
});
