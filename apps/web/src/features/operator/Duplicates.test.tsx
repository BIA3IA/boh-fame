import type { MergeCounts, MergeItem, MergeOutcome, MergePreview, OperatorDuplicates, OperatorUnmergePreview } from "@boh/contracts";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deferred, json, renderUi, stubApi } from "../../test-utils.tsx";
import { DuplicatesSection, MergeInto } from "./Duplicates.tsx";

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const none: MergeCounts = { aliases: 0, conversions: 0, products: 0, lots: 0, staples: 0, roomItems: 0, children: 0, redirects: 0 };
const datterino = { id: ID(1), name: "datterino", kind: "public" as const, baseDimension: "mass" as const };
const ciliegino = { id: ID(2), name: "pomodoro ciliegino", kind: "public" as const, baseDimension: "mass" as const };
const proposta = { id: ID(3), name: "pomodorino", kind: "proposal" as const, baseDimension: null };

const SEEN = "a".repeat(64);
const outcome = (over: Partial<MergeOutcome> = {}): MergeOutcome => ({
  source: datterino,
  target: ciliegino,
  moved: { ...none, aliases: 2, lots: 1 },
  left: { ...none, conversions: 1 },
  conversionConflicts: [{ from: "piece", to: "g", size: "medium", kept: "15", left: "12.5" }],
  recipeLines: 4,
  addedAllergens: [],
  addedMayContain: ["solfiti"],
  targetAllergens: ["latte"],
  targetMayContain: [],
  warnings: ["dimension_unknown"],
  ...over,
});
const allowed = (over?: Partial<MergeOutcome>): MergePreview => ({ allowed: true, outcome: outcome(over), fingerprint: SEEN });
const pairs = (over: Partial<OperatorDuplicates> = {}): OperatorDuplicates => ({
  pairs: { total: 1, items: [{ source: datterino, target: ciliegino, reason: "same_name", names: ["datterini", "datterini"] }] },
  distinct: { total: 0, items: [] },
  ...over,
});
const noPairs = (): OperatorDuplicates => ({ pairs: { total: 0, items: [] }, distinct: { total: 0, items: [] } });
const mergeItem = (over: Partial<MergeItem> = {}): MergeItem => ({
  id: ID(50),
  source: datterino,
  target: ciliegino,
  mergedAt: "2026-12-22T09:00:00.000Z",
  blockedBy: null,
  ...over,
});
const undoPreview: OperatorUnmergePreview = {
  mergeId: ID(50),
  fingerprint: SEEN,
  outcome: {
    source: datterino,
    target: ciliegino,
    restored: { ...none, aliases: 2 },
    edited: 1,
    left: { ...none, lots: 1 },
    recipeLines: { restored: 2, unclear: 1 },
    removedAllergens: ["solfiti"],
    removedMayContain: [],
  },
};
const conflict = (message: string) => json({ error: { code: "VERSION_CONFLICT", message, fieldErrors: {}, retryable: true, requestId: "r" } }, 409);

afterEach(() => vi.unstubAllGlobals());

describe("DuplicatesSection", () => {
  it("shows what moves and what stays before merging, then merges", async () => {
    const user = userEvent.setup();
    let merged = false;
    const posted: unknown[] = [];
    stubApi({
      "GET /operator/catalog/duplicates": () => json(merged ? noPairs() : pairs()),
      "GET /operator/catalog/merges": () => json(merged ? { total: 1, items: [mergeItem()] } : { total: 0, items: [] }),
      "GET /operator/catalog/merges/preview": () => json(allowed()),
      "POST /operator/catalog/merges": (init) => {
        merged = true;
        posted.push(JSON.parse(String(init?.body)));
        return json({ mergeId: ID(50), outcome: outcome() }, 201);
      },
    });
    renderUi(<DuplicatesSection />);
    await user.click(await screen.findByRole("button", { name: "Unisci «datterino» e «pomodoro ciliegino»" }));
    const panel = screen.getByRole("group", { name: "Unisci «datterino» a «pomodoro ciliegino»" });
    expect(await within(panel).findByText("2 sinonimi e 1 scorta in dispensa")).toBeInTheDocument();
    expect(panel).toHaveTextContent("1 conversione: «pomodoro ciliegino» ce l'ha già, e vale la sua.");
    expect(panel).toHaveTextContent("1 pezzo (medio): vale 15 g, non 12,5 g");
    expect(panel).toHaveTextContent("4 righe non cambiano");
    expect(panel).toHaveTextContent("può contenere solfiti");
    expect(panel).toHaveTextContent("Di uno dei due non sappiamo");
    expect(posted).toEqual([]);
    await user.click(within(panel).getByRole("button", { name: "Unisci a «pomodoro ciliegino»" }));
    expect(await screen.findByText("Nessuna coppia sospetta.")).toBeInTheDocument();
    expect(posted).toEqual([{ sourceId: datterino.id, targetId: ciliegino.id, fingerprint: SEEN }]);
    const said = screen.getByRole("status");
    expect(said).toHaveTextContent("«datterino» unito a «pomodoro ciliegino»");
    expect(said).toHaveFocus();
    expect(await screen.findByRole("heading", { name: "Unioni fatte" })).toBeInTheDocument();
  });

  it("«Tieni invece» swaps the two foods; a proposal can only go", async () => {
    const user = userEvent.setup();
    const asked: string[] = [];
    stubApi({
      "GET /operator/catalog/duplicates": () =>
        json(
          pairs({
            pairs: {
              total: 2,
              items: [
                { source: datterino, target: ciliegino, reason: "same_name", names: ["datterini", "datterini"] },
                { source: proposta, target: ciliegino, reason: "close_name", names: ["pomodorino", "pomodorini"] },
              ],
            },
          }),
        ),
      "GET /operator/catalog/merges": () => json({ total: 0, items: [] }),
      "GET /operator/catalog/merges/preview": (_init, url) => {
        asked.push(url.replace(/^.*\?/, ""));
        return json(allowed());
      },
    });
    renderUi(<DuplicatesSection />);
    await user.click(await screen.findByRole("button", { name: "Unisci «datterino» e «pomodoro ciliegino»" }));
    await user.click(await screen.findByRole("button", { name: "Tieni invece «datterino»" }));
    expect(await screen.findByRole("button", { name: "Unisci a «datterino»" })).toBeInTheDocument();
    expect(asked).toEqual([`sourceId=${datterino.id}&targetId=${ciliegino.id}`, `sourceId=${ciliegino.id}&targetId=${datterino.id}`]);
    await user.click(screen.getByRole("button", { name: "Annulla" }));

    expect(screen.getByText(/«pomodorino» è una proposta in attesa/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Unisci «pomodorino» e «pomodoro ciliegino»" }));
    expect(await screen.findByRole("button", { name: "Unisci a «pomodoro ciliegino»" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Tieni invece/ })).not.toBeInTheDocument();
  });

  it("says when nobody reviewed the allergens of the one that goes, and which ones will hold", async () => {
    const user = userEvent.setup();
    stubApi({
      "GET /operator/catalog/duplicates": () => json(pairs()),
      "GET /operator/catalog/merges": () => json({ total: 0, items: [] }),
      "GET /operator/catalog/merges/preview": () => json(allowed({ warnings: ["source_allergens_unknown"] })),
    });
    renderUi(<DuplicatesSection />);
    await user.click(await screen.findByRole("button", { name: "Unisci «datterino» e «pomodoro ciliegino»" }));
    expect(await screen.findByText(/Nessuno ha verificato gli allergeni di «datterino».*quelli di «pomodoro ciliegino»: latte e derivati\./)).toBeInTheDocument();
  });

  it("a refused merge says why and offers no button to do it", async () => {
    const user = userEvent.setup();
    stubApi({
      "GET /operator/catalog/duplicates": () => json(pairs()),
      "GET /operator/catalog/merges": () => json({ total: 0, items: [] }),
      "GET /operator/catalog/merges/preview": () => json({ allowed: false, reason: "dimensions", message: "Uno si misura a peso e l'altro a pezzi." } satisfies MergePreview),
    });
    renderUi(<DuplicatesSection />);
    await user.click(await screen.findByRole("button", { name: "Unisci «datterino» e «pomodoro ciliegino»" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Uno si misura a peso");
    expect(screen.queryByRole("button", { name: "Unisci a «pomodoro ciliegino»" })).not.toBeInTheDocument();
  });

  it("the outcome takes the place of its row, between the others", async () => {
    const user = userEvent.setup();
    const row = (n: number) => ({ source: { ...datterino, id: ID(100 + n), name: `alimento ${n}` }, target: ciliegino, reason: "same_name" as const, names: ["uno", "uno"] as [string, string] });
    let merged = false;
    stubApi({
      "GET /operator/catalog/duplicates": () => json(pairs({ pairs: merged ? { total: 2, items: [row(1), row(3)] } : { total: 3, items: [row(1), row(2), row(3)] } })),
      "GET /operator/catalog/merges": () => json({ total: 0, items: [] }),
      "GET /operator/catalog/merges/preview": () => json(allowed()),
      "POST /operator/catalog/merges": () => {
        merged = true;
        return json({ mergeId: ID(50), outcome: outcome() }, 201);
      },
    });
    renderUi(<DuplicatesSection />);
    await user.click(await screen.findByRole("button", { name: "Unisci «alimento 2» e «pomodoro ciliegino»" }));
    await user.click(await screen.findByRole("button", { name: "Unisci a «pomodoro ciliegino»" }));
    await waitFor(() => expect(screen.queryByText("«alimento 2» e «pomodoro ciliegino»")).not.toBeInTheDocument());
    const rows = screen.getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    expect(within(rows[1]!).getByRole("status")).toHaveTextContent("«alimento 2» unito a");
    expect(within(rows[1]!).getByRole("status")).toHaveFocus();
  });

  it.each([
    ["the row after it", 2, [1, 3], "Unisci «alimento 3» e «pomodoro ciliegino»"],
    ["the row before it, when it was the last", 3, [1, 2], "Unisci «alimento 2» e «pomodoro ciliegino»"],
    ["the button below, when it was the only one", 1, [], "Unisci altri due alimenti"],
  ] as const)("closing the outcome leaves the focus nearby, in view: %s", async (_where, chosen, others, next) => {
    const user = userEvent.setup();
    const row = (n: number) => ({ source: { ...datterino, id: ID(100 + n), name: `alimento ${n}` }, target: ciliegino, reason: "same_name" as const, names: ["uno", "uno"] as [string, string] });
    const all = [...others, chosen].sort();
    let merged = false;
    stubApi({
      "GET /operator/catalog/duplicates": () => json(pairs({ pairs: { total: merged ? others.length : all.length, items: (merged ? others : all).map(row) } })),
      "GET /operator/catalog/merges": () => json({ total: 0, items: [] }),
      "GET /operator/catalog/merges/preview": () => json(allowed()),
      "POST /operator/catalog/merges": () => {
        merged = true;
        return json({ mergeId: ID(50), outcome: outcome() }, 201);
      },
    });
    renderUi(<DuplicatesSection />);
    await user.click(await screen.findByRole("button", { name: `Unisci «alimento ${chosen}» e «pomodoro ciliegino»` }));
    await user.click(await screen.findByRole("button", { name: "Unisci a «pomodoro ciliegino»" }));
    await waitFor(() => expect(screen.queryByText(`«alimento ${chosen}» e «pomodoro ciliegino»`)).not.toBeInTheDocument());
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    await user.click(within(screen.getByRole("status")).getByRole("button", { name: "Chiudi" }));
    const button = screen.getByRole("button", { name: next });
    expect(button).toHaveFocus();
    // Never without scrolling: it would be out of sight.
    expect(focus.mock.calls.filter(([o]) => o?.preventScroll)).toEqual([]);
    focus.mockRestore();
  });

  it("closed while the list loads again, the focus does not go to the row that is leaving", async () => {
    const user = userEvent.setup();
    const later = deferred<Response>();
    let merged = false;
    stubApi({
      "GET /operator/catalog/duplicates": () => (merged ? later.promise : json(pairs())),
      "GET /operator/catalog/merges": () => json({ total: 0, items: [] }),
      "GET /operator/catalog/merges/preview": () => json(allowed()),
      "POST /operator/catalog/merges": () => {
        merged = true;
        return json({ mergeId: ID(50), outcome: outcome() }, 201);
      },
    });
    renderUi(<DuplicatesSection />);
    await user.click(await screen.findByRole("button", { name: "Unisci «datterino» e «pomodoro ciliegino»" }));
    await user.click(await screen.findByRole("button", { name: "Unisci a «pomodoro ciliegino»" }));
    await user.click(within(await screen.findByRole("status")).getByRole("button", { name: "Chiudi" }));
    const below = screen.getByRole("button", { name: "Unisci altri due alimenti" });
    expect(below).toHaveFocus();
    later.resolve(json(noPairs()));
    expect(await screen.findByText("Nessuna coppia sospetta.")).toBeInTheDocument();
    expect(below).toHaveFocus();
  });

  it("the focus goes to the preview, and back to the button on «Annulla» and «Chiudi»", async () => {
    const user = userEvent.setup();
    stubApi({
      "GET /operator/catalog/duplicates": () => json(pairs()),
      "GET /operator/catalog/merges": () => json({ total: 1, items: [mergeItem()] }),
      "GET /operator/catalog/merges/preview": () => json(allowed()),
      [`GET /operator/catalog/merges/${ID(50)}/undo`]: () => json(undoPreview),
    });
    renderUi(<DuplicatesSection />);
    const open = { name: "Unisci «datterino» e «pomodoro ciliegino»" };
    await user.click(await screen.findByRole("button", open));
    expect(screen.getByRole("group", { name: "Unisci «datterino» a «pomodoro ciliegino»" })).toHaveFocus();
    // Keeping the other one opens another preview: the focus follows it.
    await user.click(await screen.findByRole("button", { name: "Tieni invece «datterino»" }));
    expect(screen.getByRole("group", { name: "Unisci «pomodoro ciliegino» a «datterino»" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Annulla" }));
    expect(screen.getByRole("button", open)).toHaveFocus();

    const undo = { name: /^Annulla l'unione di «datterino»/ };
    await user.click(await screen.findByRole("button", undo));
    expect(screen.getByRole("group", { name: "Annulla l'unione di «datterino»" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Chiudi" }));
    expect(screen.getByRole("button", undo)).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "Unisci altri due alimenti" }));
    expect(screen.getByRole("combobox", { name: "Alimento da togliere" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Annulla" }));
    expect(screen.getByRole("button", { name: "Unisci altri due alimenti" })).toHaveFocus();
  });

  it("two foods picked by hand are never the same one", async () => {
    const user = userEvent.setup();
    const foods = [datterino, ciliegino].map(({ id, name }) => ({ id, name }));
    stubApi({
      "GET /operator/catalog/duplicates": () => json(noPairs()),
      "GET /operator/catalog/merges": () => json({ total: 0, items: [] }),
      "GET /operator/catalog/merges/preview": () => json(allowed()),
      "GET /ingredients/suggest": (_init, url) => {
        const q = new URL(url, "http://x").searchParams.get("q") ?? "";
        return json({ items: foods.filter((i) => i.name.includes(q) || q === "po") });
      },
      "POST /operator/catalog/merges": () => json({ mergeId: ID(50), outcome: outcome() }, 201),
    });
    renderUi(<DuplicatesSection />);
    await user.click(await screen.findByRole("button", { name: "Unisci altri due alimenti" }));
    const first = () => screen.getByRole("combobox", { name: "Alimento da togliere" });
    const second = (name: string) => screen.getByRole("combobox", { name: `Alimento da tenere al posto di «${name}»` });
    await user.type(first(), "datt");
    await user.click(await screen.findByRole("option", { name: "datterino" }));
    expect(second("datterino")).toHaveFocus();
    // Both foods answer to «po», and only the other one is proposed.
    await user.type(second("datterino"), "po");
    await user.click(await screen.findByRole("option", { name: "pomodoro ciliegino" }));
    expect(screen.queryByRole("option", { name: "datterino" })).not.toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Unisci «datterino» a «pomodoro ciliegino»" })).toHaveFocus();

    // The first becomes the food chosen in the second: the second is emptied.
    await user.clear(first());
    await user.type(first(), "cilie");
    await user.click(await screen.findByRole("option", { name: "pomodoro ciliegino" }));
    expect(second("pomodoro ciliegino")).toHaveValue("");
    expect(screen.queryByRole("group")).not.toBeInTheDocument();

    // With another first food, the second stays chosen.
    await user.type(second("pomodoro ciliegino"), "datt");
    await user.click(await screen.findByRole("option", { name: "datterino" }));
    await user.clear(first());
    await user.type(first(), "pomo");
    await user.click(await screen.findByRole("option", { name: "pomodoro ciliegino" }));
    expect(second("pomodoro ciliegino")).toHaveValue("datterino");
    await user.click(await screen.findByRole("button", { name: "Unisci a «datterino»" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("«pomodoro ciliegino» unito a «datterino»"));
    expect(screen.getByRole("status")).toHaveFocus();
    expect(screen.getByRole("button", { name: "Unisci altri due alimenti" })).toBeInTheDocument();
  });

  it("after a 409 nothing can be confirmed until «Ricarica» brings the new preview", async () => {
    const user = userEvent.setup();
    let changed = false;
    const ready = deferred<void>();
    const fresh = "b".repeat(64);
    const sent: string[] = [];
    stubApi({
      "GET /operator/catalog/duplicates": () => json(pairs()),
      "GET /operator/catalog/merges": () => json({ total: 0, items: [] }),
      "GET /operator/catalog/merges/preview": () => (changed ? ready.promise.then(() => json({ ...allowed({ recipeLines: 9 }), fingerprint: fresh })) : json(allowed())),
      "POST /operator/catalog/merges": (init) => {
        sent.push(JSON.parse(String(init?.body)).fingerprint);
        if (changed) return json({ mergeId: ID(50), outcome: outcome() }, 201);
        changed = true;
        return conflict("Nel frattempo è cambiato che cosa si sposta.");
      },
    });
    renderUi(<DuplicatesSection />);
    const confirm = { name: "Unisci a «pomodoro ciliegino»" };
    await user.click(await screen.findByRole("button", { name: "Unisci «datterino» e «pomodoro ciliegino»" }));
    await user.click(await screen.findByRole("button", confirm));
    const alert = await screen.findByRole("alert");
    expect(alert.parentElement).toHaveFocus();
    expect(screen.queryByRole("button", confirm)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Tieni invece/ })).not.toBeInTheDocument();
    const reload = screen.getByRole("button", { name: "Ricarica" });
    expect(reload.className).toMatch(/primary/);

    await user.click(reload);
    expect(screen.getByRole("group")).toHaveFocus();
    // The old preview is still on screen while the new one comes.
    expect(screen.getByRole("button", confirm)).toBeDisabled();
    ready.resolve();
    expect(await screen.findByText(/9 righe non cambiano/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", confirm));
    await waitFor(() => expect(sent).toEqual([SEEN, fresh]));
  });

  it("the undo waits for «Ricarica» too, and stays closed if the new preview can't be read", async () => {
    const user = userEvent.setup();
    let changed = false;
    stubApi({
      "GET /operator/catalog/duplicates": () => json(noPairs()),
      "GET /operator/catalog/merges": () => json({ total: 1, items: [mergeItem()] }),
      [`GET /operator/catalog/merges/${ID(50)}/undo`]: () => (changed ? conflict("Annulla prima quell'unione.") : json(undoPreview)),
      [`POST /operator/catalog/merges/${ID(50)}/undo`]: () => {
        changed = true;
        return conflict("Nel frattempo è cambiato.");
      },
    });
    renderUi(<DuplicatesSection />);
    await user.click(await screen.findByRole("button", { name: /^Annulla l'unione di «datterino»/ }));
    await user.click(await screen.findByRole("button", { name: "Annulla l'unione" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Nel frattempo è cambiato.");
    expect(screen.queryByRole("button", { name: "Annulla l'unione" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Ricarica" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Annulla prima quell'unione."));
    expect(screen.queryByRole("button", { name: "Annulla l'unione" })).not.toBeInTheDocument();
  });

  it("a merge someone else did first: «Ricarica» reads the pairs again", async () => {
    const user = userEvent.setup();
    let gone = false;
    stubApi({
      "GET /operator/catalog/duplicates": () => json(gone ? noPairs() : pairs()),
      "GET /operator/catalog/merges": () => json({ total: 0, items: [] }),
      "GET /operator/catalog/merges/preview": () => json(allowed()),
      "POST /operator/catalog/merges": () => {
        gone = true;
        return conflict("Uno dei due è cambiato.");
      },
    });
    renderUi(<DuplicatesSection />);
    await user.click(await screen.findByRole("button", { name: "Unisci «datterino» e «pomodoro ciliegino»" }));
    await user.click(await screen.findByRole("button", { name: "Unisci a «pomodoro ciliegino»" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Uno dei due è cambiato.");
    await user.click(screen.getByRole("button", { name: "Ricarica" }));
    expect(await screen.findByText("Nessuna coppia sospetta.")).toBeInTheDocument();
  });

  it("tells a pair apart, and puts it back", async () => {
    const user = userEvent.setup();
    let apart = false;
    const sent: unknown[] = [];
    stubApi({
      "GET /operator/catalog/duplicates": () =>
        json(apart ? { pairs: { total: 0, items: [] }, distinct: { total: 1, items: [{ a: datterino, b: ciliegino }] } } : pairs()),
      "GET /operator/catalog/merges": () => json({ total: 0, items: [] }),
      "PUT /operator/catalog/duplicates": (init) => {
        const body = JSON.parse(String(init?.body));
        sent.push(body.decision);
        apart = body.decision === "distinct";
        return json({ a: datterino, b: ciliegino, distinct: apart });
      },
    });
    renderUi(<DuplicatesSection />);
    await user.click(await screen.findByRole("button", { name: "«datterino» e «pomodoro ciliegino» non sono doppioni" }));
    expect(await screen.findByRole("heading", { name: "Segnati come diversi" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Annulla: «datterino»/ }));
    expect(await screen.findByRole("button", { name: "Unisci «datterino» e «pomodoro ciliegino»" })).toBeInTheDocument();
    expect(sent).toEqual(["distinct", "restore"]);
  });

  it("the undo says what comes back, what was edited and what stays, then does it", async () => {
    const user = userEvent.setup();
    let undone = false;
    const posted: unknown[] = [];
    stubApi({
      "GET /operator/catalog/duplicates": () => json(noPairs()),
      "GET /operator/catalog/merges": () => json(undone ? { total: 0, items: [] } : { total: 1, items: [mergeItem()] }),
      [`GET /operator/catalog/merges/${ID(50)}/undo`]: () => json(undoPreview),
      [`POST /operator/catalog/merges/${ID(50)}/undo`]: (init) => {
        undone = true;
        posted.push(JSON.parse(String(init?.body)));
        return json(undoPreview);
      },
    });
    renderUi(<DuplicatesSection />);
    await user.click(await screen.findByRole("button", { name: /^Annulla l'unione di «datterino»/ }));
    const panel = screen.getByRole("group", { name: "Annulla l'unione di «datterino»" });
    expect(await within(panel).findByText("2 sinonimi")).toBeInTheDocument();
    expect(panel).toHaveTextContent("«datterino» e «pomodoro ciliegino» tornano due alimenti separati.");
    expect(panel).toHaveTextContent("1 riga torna con le modifiche fatte dopo l'unione.");
    expect(panel).toHaveTextContent("1 scorta in dispensa: nel frattempo eliminata, spostata o mescolata con cose nuove. Resta com'è ora.");
    expect(panel).toHaveTextContent("solfiti");
    expect(panel).toHaveTextContent("2 passano a «datterino», l'alimento che nominano. 1 resta senza alimento");
    expect(undone).toBe(false);
    await user.click(within(panel).getByRole("button", { name: "Annulla l'unione" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Unioni fatte" })).not.toBeInTheDocument());
    expect(posted).toEqual([{ fingerprint: SEEN }]);
    // The last merge is undone: the list is gone, what happened is still there.
    const said = screen.getByRole("status");
    expect(said).toHaveTextContent("sono di nuovo due alimenti. Non è tornata: 1 scorta in dispensa.");
    expect(said).toHaveFocus();
    await user.click(within(said).getByRole("button", { name: "Chiudi" }));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    // No row is left nearby: the button above, not the title at the top of the section.
    expect(screen.getByRole("button", { name: "Unisci altri due alimenti" })).toHaveFocus();
  });

  it.each([
    ["1 sinonimo", { aliases: 1 }, "ce l'ha già, e vale il suo", "eliminato, spostato o mescolato con cose nuove. Resta com'è ora", "Non è tornato"],
    ["1 scorta in dispensa", { lots: 1 }, "ce l'ha già, e vale la sua", "eliminata, spostata o mescolata con cose nuove. Resta com'è ora", "Non è tornata"],
    ["3 abbinamenti ai prodotti", { products: 3 }, "li ha già, e valgono i suoi", "eliminati, spostati o mescolati con cose nuove. Restano come sono ora", "Non sono tornati"],
    ["2 conversioni", { conversions: 2 }, "le ha già, e valgono le sue", "eliminate, spostate o mescolate con cose nuove. Restano come sono ora", "Non sono tornate"],
    ["1 conversione e 1 cosa da tenere sempre", { conversions: 1, staples: 1 }, "le ha già, e valgono le sue", "eliminate, spostate o mescolate con cose nuove. Restano come sono ora", "Non sono tornate"],
    ["1 sinonimo e 1 conversione", { aliases: 1, conversions: 1 }, "li ha già, e valgono i suoi", "eliminati, spostati o mescolati con cose nuove. Restano come sono ora", "Non sono tornati"],
  ] as const)("the words agree with %s", async (what, some, stay, gone, back) => {
    const user = userEvent.setup();
    const counts = { ...none, ...some };
    const one = Object.values(counts).reduce((a, b) => a + b, 0) === 1;
    const undo = { ...undoPreview, outcome: { ...undoPreview.outcome, restored: counts, left: counts } };
    stubApi({
      "GET /operator/catalog/duplicates": () => json(pairs()),
      "GET /operator/catalog/merges": () => json({ total: 1, items: [mergeItem()] }),
      "GET /operator/catalog/merges/preview": () => json(allowed({ moved: counts, left: counts, conversionConflicts: [] })),
      [`GET /operator/catalog/merges/${ID(50)}/undo`]: () => json(undo),
      [`POST /operator/catalog/merges/${ID(50)}/undo`]: () => json(undo),
    });
    renderUi(<DuplicatesSection />);
    await user.click(await screen.findByRole("button", { name: "Unisci «datterino» e «pomodoro ciliegino»" }));
    expect(await screen.findByText(`${what}: «pomodoro ciliegino» ${stay}.`)).toBeInTheDocument();
    expect(screen.getByText(one ? "Resta da parte" : "Restano da parte")).toBeInTheDocument();
    expect(screen.getByText(`${one ? "Passa" : "Passano"} a «pomodoro ciliegino»`)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Annulla" }));

    await user.click(screen.getByRole("button", { name: /^Annulla l'unione di «datterino»/ }));
    expect(await screen.findByText(`${what}: nel frattempo ${gone}.`)).toBeInTheDocument();
    expect(screen.getByText(one ? "Non torna" : "Non tornano")).toBeInTheDocument();
    expect(screen.getByText(`${one ? "Torna" : "Tornano"} a «datterino»`)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Annulla l'unione" }));
    expect(await screen.findByRole("status")).toHaveTextContent(`${back}: ${what}.`);
  });

  it("a merge under a later one can't be undone yet, and says which goes first", async () => {
    stubApi({
      "GET /operator/catalog/duplicates": () => json(noPairs()),
      "GET /operator/catalog/merges": () => json({ total: 1, items: [mergeItem({ blockedBy: { id: ID(51), name: "pomodoro ciliegino" } })] }),
    });
    renderUi(<DuplicatesSection />);
    expect(await screen.findByText(/annulla prima l'unione di «pomodoro ciliegino»/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Annulla l'unione/ })).not.toBeInTheDocument();
  });
});

describe("MergeInto", () => {
  it("a proposal is merged into a food picked by name", async () => {
    const user = userEvent.setup();
    const posted: unknown[] = [];
    stubApi({
      "GET /ingredients/suggest": () => json({ items: [{ id: ciliegino.id, name: ciliegino.name }] }),
      "GET /operator/catalog/merges/preview": () => json(allowed()),
      "POST /operator/catalog/merges": (init) => {
        posted.push(JSON.parse(String(init?.body)));
        return json({ mergeId: ID(50), outcome: outcome() }, 201);
      },
    });
    const onDone = vi.fn();
    renderUi(<MergeInto source={proposta} onDone={onDone} onClose={() => {}} />);
    await user.type(screen.getByRole("combobox", { name: "Alimento da tenere al posto di «pomodorino»" }), "cilie");
    await user.click(await screen.findByRole("option", { name: "pomodoro ciliegino" }));
    await user.click(await screen.findByRole("button", { name: "Unisci a «pomodoro ciliegino»" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(expect.stringContaining("«pomodorino» unito a «pomodoro ciliegino»")));
    expect(posted).toEqual([{ sourceId: proposta.id, targetId: ciliegino.id, fingerprint: SEEN }]);
  });
});
