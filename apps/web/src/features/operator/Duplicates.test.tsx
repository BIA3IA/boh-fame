import type { MergeCounts, MergeItem, MergeOutcome, MergePreview, OperatorDuplicates, OperatorUnmergePreview } from "@boh/contracts";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { json, renderUi, stubApi } from "../../test-utils.tsx";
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
const conflict = (message: string) => json({ error: { code: "VERSION_CONFLICT", message, fieldErrors: {}, retryable: true, requestId: "r" } }, 409);

afterEach(() => vi.unstubAllGlobals());

describe("DuplicatesSection", () => {
  it("shows what moves and what stays before merging, then merges", async () => {
    const user = userEvent.setup();
    const onFeedback = vi.fn();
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
    renderUi(<DuplicatesSection onFeedback={onFeedback} />);
    await user.click(await screen.findByRole("button", { name: "Unisci «datterino» e «pomodoro ciliegino»" }));
    const panel = screen.getByRole("group", { name: "Unisci «datterino» a «pomodoro ciliegino»" });
    expect(await within(panel).findByText("2 sinonimi e 1 scorta in dispensa")).toBeInTheDocument();
    expect(panel).toHaveTextContent("1 conversione: «pomodoro ciliegino» li ha già");
    expect(panel).toHaveTextContent("1 pezzo (medio): vale 15 g, non 12,5 g");
    expect(panel).toHaveTextContent("4 righe non cambiano");
    expect(panel).toHaveTextContent("può contenere solfiti");
    expect(panel).toHaveTextContent("Di uno dei due non sappiamo");
    expect(posted).toEqual([]);
    await user.click(within(panel).getByRole("button", { name: "Unisci a «pomodoro ciliegino»" }));
    expect(await screen.findByText("Nessuna coppia sospetta.")).toBeInTheDocument();
    expect(posted).toEqual([{ sourceId: datterino.id, targetId: ciliegino.id, fingerprint: SEEN }]);
    expect(onFeedback).toHaveBeenCalledWith(expect.stringContaining("«datterino» unito a «pomodoro ciliegino»"));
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
    renderUi(<DuplicatesSection onFeedback={() => {}} />);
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
    renderUi(<DuplicatesSection onFeedback={() => {}} />);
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
    renderUi(<DuplicatesSection onFeedback={() => {}} />);
    await user.click(await screen.findByRole("button", { name: "Unisci «datterino» e «pomodoro ciliegino»" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Uno si misura a peso");
    expect(screen.queryByRole("button", { name: "Unisci a «pomodoro ciliegino»" })).not.toBeInTheDocument();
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
    renderUi(<DuplicatesSection onFeedback={() => {}} />);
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
    renderUi(<DuplicatesSection onFeedback={() => {}} />);
    await user.click(await screen.findByRole("button", { name: "«datterino» e «pomodoro ciliegino» non sono doppioni" }));
    expect(await screen.findByRole("heading", { name: "Segnati come diversi" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Annulla: «datterino»/ }));
    expect(await screen.findByRole("button", { name: "Unisci «datterino» e «pomodoro ciliegino»" })).toBeInTheDocument();
    expect(sent).toEqual(["distinct", "restore"]);
  });

  it("the undo says what comes back, what was edited and what stays, then does it", async () => {
    const user = userEvent.setup();
    const onFeedback = vi.fn();
    let undone = false;
    const posted: unknown[] = [];
    const answer: OperatorUnmergePreview = {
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
    stubApi({
      "GET /operator/catalog/duplicates": () => json(noPairs()),
      "GET /operator/catalog/merges": () => json(undone ? { total: 0, items: [] } : { total: 1, items: [mergeItem()] }),
      [`GET /operator/catalog/merges/${ID(50)}/undo`]: () => json(answer),
      [`POST /operator/catalog/merges/${ID(50)}/undo`]: (init) => {
        undone = true;
        posted.push(JSON.parse(String(init?.body)));
        return json(answer);
      },
    });
    renderUi(<DuplicatesSection onFeedback={onFeedback} />);
    await user.click(await screen.findByRole("button", { name: /^Annulla l'unione di «datterino»/ }));
    const panel = screen.getByRole("group", { name: "Annulla l'unione di «datterino»" });
    expect(await within(panel).findByText("2 sinonimi")).toBeInTheDocument();
    expect(panel).toHaveTextContent("1 riga torna con le modifiche fatte dopo l'unione.");
    expect(panel).toHaveTextContent("1 scorta in dispensa: nel frattempo");
    expect(panel).toHaveTextContent("solfiti");
    expect(panel).toHaveTextContent("2 passano a «datterino», l'alimento che nominano. 1 resta senza alimento");
    expect(undone).toBe(false);
    await user.click(within(panel).getByRole("button", { name: "Annulla l'unione" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Unioni fatte" })).not.toBeInTheDocument());
    expect(posted).toEqual([{ fingerprint: SEEN }]);
    expect(onFeedback).toHaveBeenCalledWith(expect.stringContaining("Non sono tornati: 1 scorta in dispensa."));
  });

  it("a merge under a later one can't be undone yet, and says which goes first", async () => {
    stubApi({
      "GET /operator/catalog/duplicates": () => json(noPairs()),
      "GET /operator/catalog/merges": () => json({ total: 1, items: [mergeItem({ blockedBy: { id: ID(51), name: "pomodoro ciliegino" } })] }),
    });
    renderUi(<DuplicatesSection onFeedback={() => {}} />);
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
    const onClose = vi.fn();
    renderUi(<MergeInto source={proposta} onFeedback={() => {}} onClose={onClose} />);
    await user.type(screen.getByRole("combobox", { name: "Alimento da tenere al posto di «pomodorino»" }), "cilie");
    await user.click(await screen.findByRole("option", { name: "pomodoro ciliegino" }));
    await user.click(await screen.findByRole("button", { name: "Unisci a «pomodoro ciliegino»" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(posted).toEqual([{ sourceId: proposta.id, targetId: ciliegino.id, fingerprint: SEEN }]);
  });
});
