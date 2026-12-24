import type { BudgetMode, PurchaseLine, Quote, QuoteRequest, RecipeDetail, Requirement, SufficiencyConfirmation, UnresolvedReason } from "@boh/contracts";
import { packagesNeeded, unitLabel } from "@boh/domain";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { Disclosure } from "../../components/ui/Disclosure.tsx";
import { Badge } from "../../components/ui/Page.tsx";
import { Pieces } from "../../components/ui/Pieces.tsx";
import { ErrorState } from "../../components/ui/Status.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { useDebounced } from "../../lib/hooks.ts";
import { usePreference } from "../../lib/preferences.ts";
import { ensureGuestSession, meQuery, queryKeys } from "../../lib/queries.ts";
import { keepUnits } from "../../lib/text.ts";
import { useAllPantries } from "../houses/data.ts";
import { useStoreChoice } from "../decide/resolved.ts";
import type { IngredientChoices } from "../recipes/IngredientList.tsx";
import f from "../forms.module.css";
import { costSummary } from "./costSummary.ts";
import { answerOf, type HaveOrBuy, headline, linesFor, namesText, rowChoice, sideNotes } from "./costView.ts";
import { CostSettings, StorePicker } from "./CostSettings.tsx";
import { euro, observedLabel, ONE_PACKAGE_ESTIMATE, parseEuroToCents, qtyLabel, unmeasuredLabel } from "./format.ts";
import { HaveOrBuyChoice, LinePrice } from "./ItemPrice.tsx";
import { contextName, insteadText, ONLY_STORE_HINT } from "./labels.ts";
import styles from "./cost.module.css";
import { PriceCredit } from "./PriceCredit.tsx";

const REASON: Record<UnresolvedReason, string> = {
  ingredient_unresolved: "ingrediente non riconosciuto",
  quantity_unknown: "quantità non indicata",
  unit_not_convertible: "non sappiamo a quanto corrisponde nel formato di questo negozio",
  pantry_quantity_unknown: "in dispensa c'è, ma non sappiamo se basta",
  no_product: "nessun prodotto in questo negozio",
  not_in_store: "questo negozio non risulta averlo",
  missing_price: "prezzo mancante",
  unavailable: "esaurito",
};

function needLabel(r: Requirement) {
  const known = r.required !== null && Number(r.required) > 0 ? qtyLabel({ value: r.required, unit: r.baseUnit }) : null;
  if (known && r.hasUnknownPart) return `${known} + ${unmeasuredLabel(r.unmeasured)}`;
  return known ?? unmeasuredLabel(r.unmeasured);
}

/** «rotolo», «pezzo»: the word the recipe counts packages with. */
const perPackage = (r: Requirement) => (r.unmeasured?.amounts ?? []).map((a) => unitLabel(a.unit, false)).join(" o ");

/** When and where a price was seen. */
function Seen({ line }: { line: PurchaseLine }) {
  return (
    <>
      {observedLabel(line.observedAt, line.observedAtPrecision)}
      {line.sourceType === "demo" ? " · demo" : line.sourceType === "manual" ? " · inserito da te" : ""}
      <PriceCredit attribution={line.attribution} />
    </>
  );
}
const seenKey = (l: PurchaseLine) => JSON.stringify([observedLabel(l.observedAt, l.observedAtPrecision), l.sourceType, l.attribution ?? null, l.fresh]);

/** «Sesamo finto · 250 g»: many names already end with the size. */
const productText = (l: PurchaseLine) => (l.productName.includes(l.packageLabel) ? l.productName : `${l.productName} · ${keepUnits(l.packageLabel)}`);

export type Answers = Record<string, SufficiencyConfirmation>;

/**
 * What one buys, one light row per ingredient: the ingredient and how much, the product and its
 * package, the price. What has no amount (q.b.) sits in the same list with the price of one package
 * and «Ce l'ho» / «Lo compro». What the pantry already covers is one line under the list.
 */
export function CostLines({
  quote,
  optionalLineIds,
  answers,
  onAnswer,
}: {
  quote: Quote;
  optionalLineIds: Set<string>;
  answers: Answers;
  onAnswer: (r: Requirement, answer: HaveOrBuy | null, buy: SufficiencyConfirmation["kind"] | null) => void;
}) {
  const unresolved = new Map<string, UnresolvedReason>();
  for (const u of [...quote.costs.missingPurchase.unresolved, ...quote.costs.fullPurchase.unresolved]) {
    if (!unresolved.has(u.requirementId)) unresolved.set(u.requirementId, u.reason);
  }
  const names = new Map(quote.requirements.map((r) => [r.requirementId, r.name]));
  const answered = (r: Requirement) => !!answers[r.requirementId];
  const atHome = quote.requirements.filter((r) => r.status === "available" && !answered(r));
  const rows = quote.requirements.filter((r) => !atHome.includes(r));
  const shown = rows.flatMap((r) => linesFor(quote, r.requirementId).lines);
  // Which row shows the price of a package that serves several: the first one in the list that buys it.
  const paidBy = new Map<string, string>();
  const has = (r: Requirement) => answers[r.requirementId]?.kind === "sufficient";
  for (const r of [...rows.filter((r) => !has(r)), ...rows.filter(has)]) {
    for (const l of linesFor(quote, r.requirementId).lines) if (!paidBy.has(l.productId)) paidBy.set(l.productId, r.requirementId);
  }
  // The same day and source for every price: said once, under the list.
  const seenOnce = shown.length > 0 && new Set(shown.map(seenKey)).size === 1 ? shown[0]! : null;

  const row = (r: Requirement) => {
    const { lines, counted } = linesFor(quote, r.requirementId);
    const reason = unresolved.get(r.requirementId);
    const choice = rowChoice(quote, r, answered(r));
    // Stale until answered again: a new answer, still on its way, already counts.
    const mine = answers[r.requirementId];
    const stale = r.confirmation !== null && !r.confirmation.valid && !(mine && mine.scale === r.scale && mine.requiredQuantity === r.required);
    const answer = stale ? null : answerOf(answers[r.requirementId]);
    const optional = r.lineIds.length > 0 && r.lineIds.every((id) => optionalLineIds.has(id));
    const notes: Array<{ text: React.ReactNode; warn?: boolean }> = [];
    if (optional) notes.push({ text: "facoltativo" });
    if (stale) notes.push({ text: "le dosi sono cambiate: scegli di nuovo", warn: true });
    else if (r.status === "partial") {
      notes.push({ text: `una parte ce l'hai in dispensa${r.missing !== null && Number(r.missing) > 0 ? `: da comprare ${qtyLabel({ value: r.missing, unit: r.baseUnit })}` : ""}` });
    } else if (!answer && r.presenceUnknownLotIds.length > 0 && r.confirmation?.kind !== "not_enough") notes.push({ text: REASON.pantry_quantity_unknown });
    if (reason && reason !== "pantry_quantity_unknown" && reason !== "quantity_unknown" && (lines.length === 0 || reason === "unit_not_convertible")) notes.push({ text: REASON[reason] });
    // q.b.: the price of one package, said as the shopping list says it.
    const onePackage = choice?.buy === "one_package" && lines.length > 0;
    if (onePackage && answer !== "have") notes.push({ text: ONE_PACKAGE_ESTIMATE });
    for (const l of lines) {
      // The shop has none of this food: what the line is instead, for this need only.
      const instead = insteadText(l.substitutes?.filter((x) => x.requirementId === r.requirementId));
      if (instead) notes.push({ text: instead });
      if (l.packagesAssumed && perPackage(r)) notes.push({ text: `una confezione per ogni ${perPackage(r)}: controlla il formato` });
      if (l.requirementIds.length > 1) {
        const others = l.requirementIds.filter((x) => x !== r.requirementId).map((x) => names.get(x) ?? "un'altra riga");
        const first = paidBy.get(l.productId);
        notes.push({
          text: first && first !== r.requirementId ? `è nella stessa confezione di ${namesText([names.get(first) ?? "un'altra riga"])}` : `la stessa confezione serve anche per ${namesText(others, Infinity)}: la paghi una volta`,
        });
      }
      if (l.promotion && l.promotion.status !== "applied" && l.promotion.status !== "not_cheaper") notes.push({ text: "offerta non applicata" });
      if (l.availability === "unavailable") notes.push({ text: "esaurito", warn: true });
      if (l.indicativeSource) notes.push({ text: "prezzo indicativo" });
      if (!seenOnce) {
        notes.push({
          text: (
            <>
              visto il <Seen line={l} />
              {l.fresh ? "" : ": può essere cambiato"}
            </>
          ),
          warn: !l.fresh,
        });
      }
    }
    return (
      <li key={r.requirementId} className={styles.line} data-choice={choice ? "" : undefined}>
        <div className={styles.what}>
          <span className={styles.name}>
            <span className={styles.ingredient}>{r.name}</span> <span className={`${styles.need} num`}>{needLabel(r)}</span>
          </span>
          {lines.map((l) => (
            <span key={l.productId} className={styles.product}>
              {productText(l)}
            </span>
          ))}
          {notes.map((n, i) => (
            <span key={i} className={styles.note} data-warn={n.warn || undefined}>
              {n.text}
            </span>
          ))}
        </div>
        <div className={styles.cost}>
          {answer === "have" ? (
            <span className={styles.muted}>ce l'hai</span>
          ) : lines.length > 0 ? (
            lines.map((l) =>
              // A package shared by several rows has its price once, on the first of them.
              (paidBy.get(l.productId) ?? r.requirementId) === r.requirementId ? (
                <LinePrice key={l.productId} line={l} counted={counted} approx={onePackage} />
              ) : (
                <span key={l.productId} className={styles.muted}>
                  già contata
                </span>
              ),
            )
          ) : (
            <span className={styles.muted}>senza prezzo</span>
          )}
        </div>
        {choice ? (
          <HaveOrBuyChoice
            name={r.name}
            value={answer}
            canBuy={choice.buy !== null || answer === "buy"}
            onChange={(v) => onAnswer(r, v, choice.buy ?? (mine && mine.kind !== "sufficient" ? mine.kind : null))}
          />
        ) : null}
      </li>
    );
  };

  return (
    <div className={styles.linesBox}>
      {rows.length > 0 ? <ul className={styles.lines}>{rows.map(row)}</ul> : null}
      {atHome.length > 0 ? (
        <p className={styles.footNote}>
          Già in dispensa: {namesText(atHome.map((r) => r.name), Infinity)}.
        </p>
      ) : null}
      {seenOnce ? (
        <p className={styles.footNote} data-warn={!seenOnce.fresh || undefined}>
          Prezzi visti il <Seen line={seenOnce} />
          {seenOnce.fresh ? "" : ": possono essere cambiati"}.
        </p>
      ) : null}
    </div>
  );
}

/**
 * What the recipe costs at a store: one closed row with the answer or what is missing for it
 * (docs/design.md, «La pagina di una ricetta»). Inside: one amount, what it leaves out, what one
 * buys for it, and behind «Cambia» what it depends on.
 */
export function CostPanel({ recipe, target, choices }: { recipe: RecipeDetail; target: string; choices: IngredientChoices }) {
  const me = useQuery(meQuery);
  const { contexts, contextId, suggested, setContextId } = useStoreChoice();
  const [pantryId, setPantryId] = usePreference("pantryId");
  const [loyalty] = usePreference("loyalty");
  const pantries = useAllPantries();
  const [answers, setAnswers] = useState<Answers>({});
  const [budgetText, setBudgetText] = useState("");
  const [budgetMode, setBudgetMode] = useState<BudgetMode>("total");
  const [requested, setRequested] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const contextKnown = contexts.data?.items.some((c) => c.id === contextId) ?? false;
  useEffect(() => {
    // "" and not null: a store that is gone was still a choice, and is not swapped for another one.
    if (contexts.data && contextId && !contextKnown) setContextId("");
  }, [contexts.data, contextId, contextKnown, setContextId]);
  const pantryKnown = pantries.items.some((p) => p.id === pantryId);
  useEffect(() => {
    // Not when they could not be read: the choice is still good, and must not be forgotten.
    if (pantries.ready && !pantries.error && pantryId && !pantryKnown) setPantryId(null);
  }, [pantries.ready, pantries.error, pantryId, pantryKnown, setPantryId]);
  // The chosen pantry is still on its way: a cost without it would be another cost.
  const pantryPending = pantryId !== null && !pantryKnown && !pantries.ready;

  const optionalLineIds = useMemo(() => new Set(recipe.ingredients.filter((l) => l.optional).map((l) => l.id)), [recipe.ingredients]);
  const alternativeIds = useMemo(() => {
    const out: string[] = [];
    const groups = new Set(recipe.ingredients.map((l) => l.alternativeGroup).filter(Boolean) as string[]);
    for (const g of groups) {
      const first = recipe.ingredients.find((l) => l.alternativeGroup === g)!;
      out.push(choices.alternatives[g] ?? first.id);
    }
    return out;
  }, [recipe.ingredients, choices.alternatives]);

  const budgetCents = budgetText.trim() ? parseEuroToCents(budgetText) : null;
  const budgetInvalid = budgetText.trim() !== "" && budgetCents === null;
  const scalable = recipe.capabilities.canScale && recipe.yield.kind !== "unknown" && target !== (recipe.yield.value ?? "1");
  const people = recipe.yield.kind === "servings" && Number(target) > 0 && Number.isInteger(Number(target)) ? Number(target) : null;

  const request: QuoteRequest | null =
    contextId && contextKnown && !pantryPending
      ? {
          recipes: [
            {
              recipeVersionId: recipe.shownVersion.id,
              targetYield: scalable ? { kind: recipe.yield.kind as "servings" | "pieces" | "weight", value: target } : null,
              selectedAlternativeIds: alternativeIds,
              selectedOptionalIngredientIds: choices.optionals,
              quantityOverrides: Object.entries(choices.rounding).map(([lineId, value]) => ({ lineId, value })),
            },
          ],
          pantryId: pantryKnown ? pantryId : null,
          salesContextId: contextId,
          loyaltyEligibility: loyalty === "1",
          sufficiencyConfirmations: Object.values(answers),
          budget: budgetCents !== null ? { amountCents: budgetCents, mode: budgetMode } : null,
        }
      : null;
  const requestKey = useDebounced(request ? JSON.stringify(request) : null, 350);
  // A visitor asks for it with a button: the estimate starts a guest session.
  const toAsk = !me.isPending && me.data == null && !requested;
  const enabled = requestKey !== null && (me.data != null || requested);

  const quote = useQuery({
    queryKey: [...queryKeys.quotes, requestKey],
    queryFn: async ({ signal }) => {
      await ensureGuestSession();
      return api<Quote>("/quotes", { method: "POST", body: JSON.parse(requestKey!) as QuoteRequest, signal });
    },
    enabled,
    // It updates by itself when anything changes; coming back later reads the prices again.
    staleTime: 10 * 60_000,
    gcTime: 5 * 60_000,
    retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 2,
    refetchOnWindowFocus: false,
    placeholderData: keepPreviousData,
  });
  const q = quote.data;

  const answer = (r: Requirement, a: HaveOrBuy | null, buy: SufficiencyConfirmation["kind"] | null) =>
    setAnswers((c) => {
      const next = { ...c };
      const kind = a === "have" ? "sufficient" : a === "buy" ? buy : null;
      if (kind === null) delete next[r.requirementId];
      else next[r.requirementId] = { requirementId: r.requirementId, kind, requiredQuantity: r.required, scale: r.scale, packages: packagesNeeded(r) };
      return next;
    });

  const [open, setOpen] = useState(false);
  const result = useRef<HTMLDivElement>(null);
  const currentContext = contexts.data?.items.find((c) => c.id === contextId) ?? null;
  // What the closed row says. `settled`: a final answer, worth reading aloud when it changes.
  const row = ((): { main: string; more: string | null; settled: boolean } => {
    const working = { main: "Calcolo…", more: null, settled: false };
    if (contexts.isPending) return working;
    if (contexts.isError && !contexts.data) return { main: "Non riusciamo a leggere i negozi", more: null, settled: true };
    if (!currentContext) return { main: "Scegli un negozio", more: null, settled: true };
    if (me.isPending) return working;
    if (toAsk) return { main: "Da calcolare", more: null, settled: true };
    // The choices moved on and the answer didn't yet: the old amount would sit next to the new store.
    if (!request || JSON.stringify(request) !== requestKey || quote.isPlaceholderData) return working;
    if (q) return { ...costSummary(q), settled: true };
    return quote.isError ? { main: "Calcolo non riuscito", more: null, settled: true } : working;
  })();
  const rowText = [row.main, row.more, currentContext ? contextName(currentContext) : null].filter(Boolean).join(" · ");
  // With the row closed nothing else tells that new servings changed the cost.
  const lastSaid = useRef<string | null>(null);
  const [said, setSaid] = useState("");
  useEffect(() => {
    if (!row.settled || lastSaid.current === rowText) return;
    if (lastSaid.current !== null && !open) setSaid(`Costo: ${rowText}`);
    lastSaid.current = rowText;
  }, [row.settled, rowText, open]);

  if (!recipe.capabilities.canEstimateCost) {
    return (
      <section className={styles.none} aria-label="Costo">
        <h2 className={styles.title}>Costo</h2>
        <p className={f.hint}>Questa ricetta non ha ingredienti strutturati: non possiamo stimarne il costo.</p>
      </section>
    );
  }

  const store = {
    stores: contexts.data?.items,
    storesFailed: contexts.isError && !contexts.data,
    value: contextId ?? "",
    onChange: setContextId,
    suggested,
  };
  // «Esselunga, Pavia · senza dispensa · con carta»: what the amount depends on, in one line.
  const where = currentContext
    ? [
        `${contextName(currentContext)}${currentContext.city ? `, ${currentContext.city}` : ""}${currentContext.channel === "online" ? " online" : ""}`,
        q?.pantry ? `dispensa «${q.pantry.name}»` : pantryKnown ? `dispensa «${pantries.items.find((p) => p.id === pantryId)?.label ?? ""}»` : "senza dispensa",
        q?.loyaltyEligibility ? "con carta" : null,
        budgetCents !== null ? `budget ${euro(budgetCents)}${budgetMode === "per_person" ? " a persona" : ""}` : null,
      ].filter((p): p is string => !!p)
    : [];
  const openSettings = (e: MouseEvent<HTMLButtonElement>) => {
    // Safari doesn't focus a pressed button, and the window gives the focus back to what had it.
    e.currentTarget.focus();
    setSettingsOpen(true);
  };
  const whereRow = (
    <div className={styles.where}>
      <Pieces className={styles.whereText} parts={where} />
      <Button variant="secondary" className="fill-narrow" aria-haspopup="dialog" onClick={openSettings}>
        Cambia
      </Button>
      {/* A store in use that nobody chose: why this one. */}
      {suggested ? <p className={styles.whereHint}>{ONLY_STORE_HINT}</p> : null}
    </div>
  );

  const h = q ? headline(q, people) : null;
  const budget = q?.budget;
  const old = q && (q.costs.missingPurchase.freshness === "stale" || q.costs.missingPurchase.freshness === "mixed");

  return (
    <section className={styles.panel} aria-label="Costo" aria-busy={quote.isFetching}>
      <p className="visually-hidden" role="status">
        {said}
      </p>
      <Disclosure
        look="box"
        className={styles.row}
        open={open}
        onOpenChange={setOpen}
        title={
          <>
            <span role="heading" aria-level={2}>
              Costo
            </span>
            {q?.dataMode === "demo" ? <Badge tone="demo">Prezzi demo</Badge> : null}
          </>
        }
        hint={
          <>
            <strong className={styles.amount}>{row.main}</strong>
            {row.more ? ` · ${row.more}` : null}
            {currentContext ? ` · ${contextName(currentContext)}` : null}
          </>
        }
      >
        <div ref={result} tabIndex={-1} className={styles.result}>
          {!contextId || !contextKnown ? (
            <div className={styles.noStore}>
              <p>Scegli il negozio dove fai la spesa: il costo si calcola con i suoi prezzi.</p>
              {contexts.isError && !contexts.data ? <ErrorState error={contexts.error} onRetry={() => void contexts.refetch()} /> : <StorePicker {...store} />}
            </div>
          ) : toAsk ? (
            <>
              <div className={styles.noStore}>
                <p>Calcoliamo il costo con i prezzi di {currentContext ? contextName(currentContext) : "questo negozio"}.</p>
                <Button
                  variant="secondary"
                  className="fill-narrow"
                  onClick={() => {
                    setRequested(true);
                    // The button goes away: the focus waits where the answer appears.
                    result.current?.focus();
                  }}
                >
                  Calcola il costo
                </Button>
              </div>
              {whereRow}
            </>
          ) : quote.isError && !q ? (
            <>
              <ErrorState error={quote.error} onRetry={() => void quote.refetch()} />
              {whereRow}
            </>
          ) : !q || !h ? (
            <p className={f.hint} role="status">
              Calcolo il costo…
            </p>
          ) : (
            <>
              <div className={styles.top}>
                <div className={styles.answer}>
                  <p className={styles.big} data-amount={h.isAmount || undefined}>
                    {h.main}
                  </p>
                  {h.perPerson || h.without ? <Pieces className={styles.under} parts={[h.perPerson, h.without].filter((p): p is string => !!p)} /> : null}
                  {budget ? (
                    <p className={styles.budgetStatus} data-status={budget.status}>
                      {budget.status === "within"
                        ? `Nel budget di ${euro(budget.totalBudgetCents ?? budget.amountCents)}${budget.mode === "per_person" && budget.people ? ` (${budget.people} persone)` : ""}.`
                        : budget.status === "over"
                          ? `Oltre il budget di ${euro(budget.totalBudgetCents ?? budget.amountCents)}.`
                          : `Budget: non possiamo ancora dirlo${budget.reason ? `. ${budget.reason}` : "."}`}
                    </p>
                  ) : null}
                  {old ? <p className={styles.warn}>Alcuni prezzi non sono recenti.</p> : null}
                </div>
                {whereRow}
              </div>
              {sideNotes(q).map((n) => (
                <p key={n} className={styles.side}>
                  {n}
                </p>
              ))}
              <CostLines quote={q} optionalLineIds={optionalLineIds} answers={answers} onAnswer={answer} />
              {q.excluded.length > 0 || q.assumptions.length > 0 ? (
                <div className={styles.fine}>
                  {q.excluded.length > 0 ? (
                    <p>
                      Non contati:{" "}
                      {q.excluded
                        .map(
                          (e) =>
                            `${e.name} (${e.reason === "tap_water" ? "acqua del rubinetto" : e.reason === "optional_not_selected" ? "facoltativo non scelto" : "alternativa non scelta"})`,
                        )
                        .join(", ")}
                      .
                    </p>
                  ) : null}
                  {q.assumptions.map((a) => (
                    <p key={a}>{a}</p>
                  ))}
                </div>
              ) : null}
              <ButtonLink variant="secondary" to={`/negozi/${q.context.salesContextId}`} className="fill-narrow">
                Inserisci o correggi un prezzo
              </ButtonLink>
              {quote.isError ? <ErrorState error={quote.error} onRetry={() => void quote.refetch()} /> : null}
            </>
          )}
        </div>
      </Disclosure>
      {settingsOpen ? (
        <CostSettings
          store={store}
          current={currentContext}
          pantry={{ value: pantryKnown ? pantryId! : "", options: pantries.items.map((p) => ({ value: p.id, label: p.label })), onChange: setPantryId }}
          budget={{ text: budgetText, mode: budgetMode, setText: setBudgetText, setMode: setBudgetMode, invalid: budgetInvalid }}
          onClose={() => setSettingsOpen(false)}
        />
      ) : null}
    </section>
  );
}
