import type { OwnFood, OwnFoods, OwnMergeItem, OwnMergePreview, OwnUnmergePreview } from "@boh/contracts";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiError, type Handler, json, renderUi, stubApi } from "../../test-utils.tsx";
import { OwnFoodsPage } from "./OwnFoodsPage.tsx";

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const unused: OwnFood["usage"] = { recipes: 0, lots: 0, staples: 0, lists: 0, houseLists: 0, rooms: 0, inHousePantry: false };
const food = (n: number, name: string, over: Partial<OwnFood> = {}): OwnFood => ({ id: ID(n), name, department: null, usage: unused, avoided: false, ...over });
const arso = food(1, "miglio arso", { usage: { ...unused, recipes: 2 } });
const bruciato = food(2, "miglio bruciato", { usage: { ...unused, lots: 1 } });
const ref = ({ id, name }: OwnFood) => ({ id, name });
const SEEN = "a".repeat(64);
const MERGE = ID(50);

const page = (over: Partial<OwnFoods> = {}): OwnFoods => ({ foods: [arso, bruciato], pairs: { total: 1, items: [{ sourceId: arso.id, targetId: bruciato.id, reason: "close_name" }] }, distinct: [], ...over });
const preview = (source: OwnFood, target: OwnFood, fingerprint = SEEN): OwnMergePreview => ({
  allowed: true,
  fingerprint,
  outcome: { source: ref(source), target: ref(target), usage: source.usage, avoided: "none", sameStaples: 0, addedAllergens: [], dimensionUnknown: false },
});
const back = (over: Partial<OwnUnmergePreview["outcome"]> = {}): OwnUnmergePreview => ({
  mergeId: MERGE,
  fingerprint: SEEN,
  outcome: { source: ref(arso), target: ref(bruciato), usage: arso.usage, staysOnTarget: 0, unclearLines: 0, avoided: false, ...over },
});
const item = (over: Partial<OwnMergeItem> = {}): OwnMergeItem => ({ id: MERGE, source: ref(arso), target: ref(bruciato), mergedAt: "2026-12-22T09:00:00.000Z", blocked: null, ...over });
const conflict = (message: string) => json({ error: { code: "VERSION_CONFLICT", message, fieldErrors: {}, retryable: true, requestId: "r" } }, 409);

/** A server that remembers whether the two are merged, and what it was sent. */
function serve(handlers: Record<string, Handler> = {}, kind = "account") {
  const server = { merged: false, sent: [] as unknown[] };
  const send = (init: RequestInit | undefined) => server.sent.push(JSON.parse(String(init?.body)));
  stubApi({
    "GET /me": () => (kind === "none" ? apiError(401, "UNAUTHENTICATED") : json({ kind })),
    "GET /ingredients/own": () => json(server.merged ? page({ foods: [bruciato], pairs: { total: 0, items: [] } }) : page()),
    "GET /ingredients/own/merges": () => json({ items: server.merged ? [item()] : [] }),
    "GET /ingredients/own/merges/preview": (_init, url) => json(url.includes(`sourceId=${arso.id}`) ? preview(arso, bruciato) : preview(bruciato, arso, "b".repeat(64))),
    "POST /ingredients/own/merges": (init) => {
      send(init);
      server.merged = true;
      return json({ mergeId: MERGE, outcome: (preview(arso, bruciato) as { outcome: unknown }).outcome }, 201);
    },
    [`GET /ingredients/own/merges/${MERGE}/undo`]: () => json(back()),
    [`POST /ingredients/own/merges/${MERGE}/undo`]: (init) => {
      send(init);
      server.merged = false;
      return json({ mergeId: MERGE, outcome: back().outcome });
    },
    ...handlers,
  });
  renderUi(<OwnFoodsPage />);
  return server;
}
const UNISCI = "Unisci «Miglio bruciato» e «Miglio arso»";

afterEach(() => vi.unstubAllGlobals());

describe("OwnFoodsPage", () => {
  it("merges a pair after telling what changes, and «Annulla» brings it back", async () => {
    const user = userEvent.setup();
    const server = serve();
    await user.click(await screen.findByRole("button", { name: UNISCI }));
    const win = screen.getByRole("dialog", { name: "Unisci due alimenti" });
    // The older is the one proposed to stay.
    expect(within(win).getByRole("radio", { name: /Miglio bruciato/ })).toBeChecked();
    expect(await within(win).findByText(/«Miglio arso» vale come «Miglio bruciato»/)).toBeInTheDocument();
    await user.click(within(win).getByRole("button", { name: "Unisci" }));

    const notice = await screen.findByText("«Miglio arso» ora è «Miglio bruciato».");
    expect(server.sent).toEqual([{ sourceId: arso.id, targetId: bruciato.id, fingerprint: SEEN }]);
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(screen.queryByRole("button", { name: UNISCI })).toBeNull());
    expect(screen.getByText("Unioni fatte")).toBeInTheDocument();

    await user.click(within(notice.closest("li")!).getByRole("button", { name: "Annulla" }));
    expect(await screen.findByText("«Miglio arso» e «Miglio bruciato» sono di nuovo due alimenti.")).toBeInTheDocument();
    expect(server.sent[1]).toEqual({ fingerprint: SEEN });
    expect(await screen.findByRole("button", { name: UNISCI })).toBeInTheDocument();
  });

  it("keeps the notice and its «Annulla» when the refresh after a merge fails", async () => {
    const user = userEvent.setup();
    let reads = 0;
    serve({ "GET /ingredients/own": () => (reads++ === 0 ? json(page()) : apiError(503, "UNAVAILABLE")) });
    await user.click(await screen.findByRole("button", { name: UNISCI }));
    const win = screen.getByRole("dialog");
    await within(win).findByText(/vale come/);
    await user.click(within(win).getByRole("button", { name: "Unisci" }));
    const notice = await screen.findByText("«Miglio arso» ora è «Miglio bruciato».");
    await waitFor(() => expect(reads).toBeGreaterThan(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(notice).toBeInTheDocument();
    expect(within(notice.closest("li")!).getByRole("button", { name: "Annulla" })).toBeInTheDocument();
  });

  it("keeps the other name when that one is chosen, with its own fingerprint", async () => {
    const user = userEvent.setup();
    const server = serve();
    await user.click(await screen.findByRole("button", { name: UNISCI }));
    const win = screen.getByRole("dialog");
    await user.click(within(win).getByRole("radio", { name: /Miglio arso/ }));
    expect(await within(win).findByText("Dispensa")).toBeInTheDocument();
    await user.click(within(win).getByRole("button", { name: "Unisci" }));
    await waitFor(() => expect(server.sent).toEqual([{ sourceId: bruciato.id, targetId: arso.id, fingerprint: "b".repeat(64) }]));
  });

  it("asks to read the preview again when something changed meanwhile", async () => {
    const user = userEvent.setup();
    serve({ "POST /ingredients/own/merges": () => conflict("Nel frattempo è cambiato qualcosa.") });
    await user.click(await screen.findByRole("button", { name: UNISCI }));
    const win = screen.getByRole("dialog");
    await within(win).findByText("Ricette");
    await user.click(within(win).getByRole("button", { name: "Unisci" }));
    expect(await within(win).findByText("Nel frattempo è cambiato qualcosa.")).toBeInTheDocument();
    expect(within(win).queryByRole("button", { name: "Unisci" })).toBeNull();
    await user.click(within(win).getByRole("button", { name: "Ricarica" }));
    expect(await within(win).findByRole("button", { name: "Unisci" })).toBeInTheDocument();
  });

  it("says why two foods can't be merged, without the button", async () => {
    const user = userEvent.setup();
    serve({ "GET /ingredients/own/merges/preview": () => json({ allowed: false, reason: "dimensions", message: "Si misurano in modo diverso." }) });
    await user.click(await screen.findByRole("button", { name: UNISCI }));
    const win = screen.getByRole("dialog");
    expect(await within(win).findByText("Si misurano in modo diverso.")).toBeInTheDocument();
    expect(within(win).queryByRole("button", { name: "Unisci" })).toBeNull();
  });

  it("doesn't undo at once when something wouldn't come back: it tells first", async () => {
    const user = userEvent.setup();
    const server = serve({ [`GET /ingredients/own/merges/${MERGE}/undo`]: () => json(back({ staysOnTarget: 1 })) });
    await user.click(await screen.findByRole("button", { name: UNISCI }));
    await within(screen.getByRole("dialog")).findByText("Ricette");
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Unisci" }));
    const notice = await screen.findByText("«Miglio arso» ora è «Miglio bruciato».");
    await user.click(within(notice.closest("li")!).getByRole("button", { name: "Annulla" }));
    const win = await screen.findByRole("dialog", { name: "Annulla l'unione" });
    expect(await within(win).findByText(/cambiata dopo l'unione/)).toBeInTheDocument();
    expect(server.sent).toHaveLength(1);
    await user.click(within(win).getByRole("button", { name: "Annulla l'unione" }));
    expect(await screen.findByText(/sono di nuovo due alimenti/)).toBeInTheDocument();
  });

  it("lists the merges made, and says why one can't be undone", async () => {
    const user = userEvent.setup();
    serve({
      "GET /ingredients/own/merges": () => json({ items: [item(), item({ id: ID(51), blocked: "merged_again" }), item({ id: ID(52), blocked: "now_public" })] }),
    });
    await user.click(await screen.findByText("Unioni fatte"));
    expect(screen.getByText(/annulla prima l'unione di «Miglio bruciato»/)).toBeInTheDocument();
    expect(screen.getByText(/è nel catalogo di tutti/)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Annulla l'unione di «Miglio arso» e «Miglio bruciato»" })).toHaveLength(1);
  });

  it("tells two foods apart, and takes it back", async () => {
    const user = userEvent.setup();
    let distinct = false;
    const sent: unknown[] = [];
    serve({
      "GET /ingredients/own": () => json(distinct ? page({ pairs: { total: 0, items: [] }, distinct: [{ a: ref(bruciato), b: ref(arso) }] }) : page()),
      "PUT /ingredients/own/duplicates": (init) => {
        const body = JSON.parse(String(init?.body)) as { decision: string };
        sent.push(body);
        distinct = body.decision === "distinct";
        return json({ a: ref(bruciato), b: ref(arso), distinct });
      },
    });
    await user.click(await screen.findByRole("button", { name: "Sono diversi: «Miglio bruciato» e «Miglio arso»" }));
    const notice = await screen.findByText(/restano due alimenti/);
    expect(await screen.findByText("Segnati come diversi")).toBeInTheDocument();
    await user.click(within(notice.closest("li")!).getByRole("button", { name: /^Annulla/ }));
    expect(await screen.findByRole("button", { name: UNISCI })).toBeInTheDocument();
    expect(sent).toEqual(["distinct", "restore"].map((decision) => ({ aId: bruciato.id, bId: arso.id, decision })));
  });

  it("shows a few foods to choose from by hand, and finds the others", async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 12 }, (_, i) => food(i + 10, i === 11 ? "orzo soffiato" : `alimento ${String.fromCharCode(97 + i)}`));
    serve({ "GET /ingredients/own": () => json(page({ foods: many, pairs: { total: 0, items: [] } })), "GET /ingredients/own/merges/preview": () => json(preview(many[11]!, many[0]!)) });
    const byHand = await screen.findByText("Scegli tu due alimenti");
    await user.click(byHand);
    expect(screen.getAllByRole("checkbox")).toHaveLength(5);
    await user.click(within(byHand.closest("details")!).getByRole("button", { name: "Mostra altri alimenti" }));
    expect(screen.getAllByRole("checkbox")).toHaveLength(10);
    await user.click(screen.getByRole("checkbox", { name: /Alimento a/ }));
    const search = screen.getByRole("searchbox", { name: "Cerca tra i tuoi alimenti" });
    await user.type(search, "ORZO");
    await user.click(screen.getByRole("checkbox", { name: /Orzo soffiato/ }));
    await user.clear(search);
    // Two are enough: the others wait until one is taken off.
    expect(screen.getByRole("checkbox", { name: /Alimento b/ })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: /Alimento a/ })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Unisci questi due" }));
    expect(within(screen.getByRole("dialog")).getByRole("radio", { name: /Alimento a/ })).toBeChecked();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Annulla" }));
    await user.type(search, "niente del genere");
    expect(screen.getByText("Nessuno dei tuoi alimenti si chiama così.")).toBeInTheDocument();
  });

  it("shows five pairs, then the others", async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 14 }, (_, i) => food(i + 10, `alimento ${i}`));
    const items = Array.from({ length: 7 }, (_, i) => ({ sourceId: many[2 * i]!.id, targetId: many[2 * i + 1]!.id, reason: "close_name" as const }));
    serve({ "GET /ingredients/own": () => json(page({ foods: many, pairs: { total: 7, items } })) });
    expect(await screen.findAllByRole("button", { name: /^Unisci «/ })).toHaveLength(5);
    await user.click(screen.getByRole("button", { name: "Mostra altri doppioni" }));
    expect(screen.getAllByRole("button", { name: /^Unisci «/ })).toHaveLength(7);
  });

  it("has something useful to say when there is nothing to merge", async () => {
    serve({ "GET /ingredients/own": () => json(page({ foods: [], pairs: { total: 0, items: [] } })) });
    expect(await screen.findByText("Non hai aggiunto alimenti")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Aggiungi un alimento" })).toBeInTheDocument();
    expect(screen.queryByText("Scegli tu due alimenti")).toBeNull();
  });

  it("offers to choose by hand when no names are alike", async () => {
    serve({ "GET /ingredients/own": () => json(page({ pairs: { total: 0, items: [] } })) });
    expect(await screen.findByText("Nessun doppione")).toBeInTheDocument();
    expect(screen.getByText("Scegli tu due alimenti")).toBeInTheDocument();
  });

  it("is for who has an account", async () => {
    serve({}, "none");
    expect(await screen.findByText("I tuoi alimenti sono per chi ha un account")).toBeInTheDocument();
  });

  it("adds the first food from the empty page, and says it", async () => {
    const user = userEvent.setup();
    const nuovo = food(9, "miglio soffiato");
    let foods: OwnFood[] = [];
    serve({
      "GET /ingredients/own": () => json(page({ foods, pairs: { total: 0, items: [] } })),
      "POST /ingredients/resolve": () => json({ items: [{ name: "miglio soffiato", status: "unresolved", ingredient: null, candidates: [] }] }),
      "POST /ingredients/proposals": () => {
        foods = [nuovo];
        return json({ id: nuovo.id, name: nuovo.name }, 201);
      },
    });
    await screen.findByText("Non hai aggiunto alimenti");
    await user.click(screen.getByRole("button", { name: "Aggiungi un alimento" }));
    const win = screen.getByRole("dialog", { name: "Aggiungi un alimento" });
    await user.type(within(win).getByLabelText("Nome"), "miglio soffiato{Enter}");
    expect(await screen.findByText(/«Miglio soffiato» aggiunto/)).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await screen.findByText("Tutti i tuoi alimenti")).toBeInTheDocument();
  });
});
