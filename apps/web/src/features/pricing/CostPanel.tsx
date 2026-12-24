import type {
  BudgetMode,
  CostMetric,
  PurchaseLine,
  Quote,
  QuoteRequest,
  RecipeDetail,
  Requirement,
  RequirementStatus,
  SufficiencyConfirmation,
  UnresolvedReason,
} from "@boh/contracts";
import { costGaps, packagesNeeded, unitLabel } from "@boh/domain";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { Disclosure } from "../../components/ui/Disclosure.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { Badge } from "../../components/ui/Page.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { ErrorState } from "../../components/ui/Status.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { useDebounced } from "../../lib/hooks.ts";
import { usePreference } from "../../lib/preferences.ts";
import { ensureGuestSession, meQuery, queryKeys } from "../../lib/queries.ts";
import { keepUnits } from "../../lib/text.ts";
import { useAllPantries } from "../houses/data.ts";
import { SignInHint } from "../account/AccountGate.tsx";
import { useAccess } from "../account/account.ts";
import { useStoreChoice } from "../decide/resolved.ts";
import type { IngredientChoices } from "../recipes/IngredientList.tsx";
import f from "../forms.module.css";
import { costSummary } from "./costSummary.ts";
import { euro, observedLabel, parseEuroToCents, qtyLabel, unmeasuredLabel } from "./format.ts";
import { contextName, ONLY_STORE_HINT } from "./labels.ts";
import styles from "./cost.module.css";
import { LoyaltyCheck } from "./LoyaltyCheck.tsx";
import { gapsText, partialCost } from "./partial.ts";
import { PriceCredit } from "./PriceCredit.tsx";

const REASON: Record<UnresolvedReason, string> = {
  ingredient_unresolved: "ingrediente non riconosciuto",
  quantity_unknown: "quantità non indicata",
  unit_not_convertible: "non sappiamo quanto pesa",
  pantry_quantity_unknown: "non sappiamo se quello in dispensa basta",
  no_product: "nessun prodotto in questo negozio",
  missing_price: "prezzo mancante",
  unavailable: "esaurito",
};

const METRICS = [
  { key: "missingPurchase", title: "Da spendere", hint: "Solo quello che manca, in confezioni intere." },
  { key: "fullPurchase", title: "Spesa partendo da zero", hint: "Tutto in confezioni intere, senza dispensa." },
  { key: "consumption", title: "Valore degli ingredienti usati", hint: "Solo la parte che finisce nel piatto." },
] as const;

function MetricTile({ metric, title, hint, primary }: { metric: CostMetric; title: string; hint: string; primary?: boolean }) {
  const partial = partialCost(metric);
  let value: string;
  let note: string;
  if (metric.totalCents !== null) {
    value = euro(metric.totalCents);
    note = metric.totalGroups === 0 || (primary && metric.totalCents === 0) ? "Hai già tutto" : "Completo";
  } else if (metric.estimatedTotalCents !== null) {
    value = `circa ${euro(metric.estimatedTotalCents)}`;
    note = "Alcuni prezzi sono indicativi";
  } else {
    value = partial ? `${partial.amount} + ?` : "Non calcolabile";
    note = gapsText(costGaps(metric));
  }
  return (
    <div
      role="group"
      aria-label={title}
      className={styles.tile}
      data-primary={primary || undefined}
      data-complete={metric.coverage === "complete" || undefined}
    >
      <p className={styles.tileTitle}>{title}</p>
      <p className={styles.tileValue}>{value}</p>
      <p className={styles.tileNote}>
        {note}
        {metric.totalGroups > 0 ? (
          <span className={styles.coverage}>
            {" "}
            · {metric.coveredGroups} di {metric.totalGroups} {metric.totalGroups === 1 ? "ingrediente" : "ingredienti"} nel conto
          </span>
        ) : null}
      </p>
      {metric.freshness === "stale" || metric.freshness === "mixed" ? <Badge tone="warning">Alcuni prezzi non sono recenti</Badge> : null}
      <p className={styles.tileHint}>{hint}</p>
    </div>
  );
}

function needLabel(r: Requirement) {
  const known = r.required !== null && Number(r.required) > 0 ? qtyLabel({ value: r.required, unit: r.baseUnit }) : null;
  if (known && r.hasUnknownPart) return `${known} + ${unmeasuredLabel(r.unmeasured)}`;
  return known ?? unmeasuredLabel(r.unmeasured);
}

/** «: da comprare 140 g»: how much of it is still to buy, when it is known. */
const missingLabel = (r: Requirement) => (r.missing !== null && Number(r.missing) > 0 ? `: da comprare ${qtyLabel({ value: r.missing, unit: r.baseUnit })}` : "");

/** «rotolo», «pezzo»: the word the recipe counts packages with. */
const perPackage = (r: Requirement) => (r.unmeasured?.amounts ?? []).map((a) => unitLabel(a.unit, false)).join(" o ");

/** There is nothing one can count for it: what the shop has is loose, or by weight. */
const notConvertible = (quote: Quote, requirementId: string) =>
  [...quote.costs.missingPurchase.unresolved, ...quote.costs.fullPurchase.unresolved].some((u) => u.requirementId === requirementId && u.reason === "unit_not_convertible");

/** To settle by hand: also what is missing but can't be counted, «1 confezione» of what the shop sells loose or «3 pezzi» of what it sells by weight. */
const toSettle = (quote: Quote, r: Requirement) =>
  r.status === "to_confirm" || (r.confirmation !== null && !r.confirmation.valid) || (r.status === "to_buy" && notConvertible(quote, r.requirementId));

function Confirm({ req, onePackage, uncountable, onConfirm }: { req: Requirement; onePackage: boolean; uncountable: boolean; onConfirm: (kind: SufficiencyConfirmation["kind"] | null) => void }) {
  // «Non basta», already said, is not asked again.
  const inPantry = req.presenceUnknownLotIds.length > 0 && !(req.confirmation?.valid && req.confirmation.kind === "not_enough");
  const invalid = req.confirmation && !req.confirmation.valid;
  return (
    <li className={styles.confirm}>
      <p className={styles.confirmTitle}>{req.name}</p>
      <p className={f.hint}>
        {invalid
          ? "Le dosi sono cambiate dall'ultima conferma: confermi di nuovo?"
          : inPantry
            ? "Hai questo ingrediente, ma non sappiamo se basta."
            : req.ingredient === null
              ? "Non sappiamo quale prodotto corrisponde a questa riga."
              : uncountable
                ? `Per la ricetta: ${needLabel(req)}. Non sappiamo a quanto corrisponde nel formato di questo negozio.`
                : `Serve ${needLabel(req)}: quanto ne usi lo decidi tu.`}
      </p>
      {req.ingredient !== null ? (
        <div className="fill-rows" role="group" aria-label={`Conferma per ${req.name}`}>
          <Button variant="secondary" onClick={() => onConfirm("sufficient")}>
            {inPantry ? "Basta" : "Ce l'ho, basta"}
          </Button>
          {/* «1 rotolo» already says how many to buy: there the answer is «Non basta». Not when the shop has it loose. */}
          {onePackage ? (
            <Button variant="secondary" onClick={() => onConfirm("one_package")}>
              Compro una confezione
            </Button>
          ) : null}
          {inPantry ? (
            <Button variant="secondary" onClick={() => onConfirm("not_enough")}>
              Non basta
            </Button>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

/** What only a person can say: whether the pantry has enough, or how much to buy. */
export function ToConfirm({ quote, onConfirm }: { quote: Quote; onConfirm: (r: Requirement) => (kind: SufficiencyConfirmation["kind"] | null) => void }) {
  const titleId = useId();
  const rows = quote.requirements.filter((r) => toSettle(quote, r));
  if (rows.length === 0) return null;
  return (
    <section aria-labelledby={titleId} className={styles.confirmBox}>
      <h3 id={titleId} className={styles.subTitle}>
        Da confermare
      </h3>
      <ul className={styles.confirmList}>
        {rows.map((r) => {
          const uncountable = notConvertible(quote, r.requirementId);
          return <Confirm key={r.requirementId} req={r} uncountable={uncountable} onePackage={r.hasUnknownPart && (packagesNeeded(r) === null || uncountable)} onConfirm={onConfirm(r)} />;
        })}
      </ul>
    </section>
  );
}

const linesOf = (lines: PurchaseLine[] | undefined, requirementId: string) => (lines ?? []).filter((l) => l.requirementIds.includes(requirementId));

/** The lines to show for a need: what is counted, or what one would buy for it, which is in no total. */
function linesFor(quote: Quote, requirementId: string): PurchaseLine[] {
  const all = linesOf(quote.purchaseLines, requirementId);
  const missing = all.filter((l) => l.metric === "missing_purchase");
  if (missing.length > 0) return missing;
  return all.length > 0 ? all : linesOf(quote.possibleLines, requirementId);
}

const GROUPS: Array<{ title: string; hint: string | null; has: RequirementStatus[] }> = [
  { title: "Da comprare", hint: null, has: ["to_buy", "partial"] },
  { title: "Da confermare", hint: "Non sono in «Da spendere»: qui vedi quanto costano se li compri.", has: ["to_confirm"] },
  { title: "In dispensa", hint: "Non serve comprarli. Il prezzo è quello che spenderesti a ricomprarli.", has: ["available"] },
];

/** Its group. One with nothing but a possible purchase is in no total: it is not «Da comprare», whatever the pantry says. */
function groupOf(quote: Quote, r: Requirement): RequirementStatus {
  const counted = linesOf(quote.purchaseLines, r.requirementId).length > 0;
  return r.status !== "available" && !counted && linesOf(quote.possibleLines, r.requirementId).length > 0 ? "to_confirm" : r.status;
}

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

function PriceOf({ line }: { line: PurchaseLine }) {
  const estimate = line.variableWeight || line.indicativeSource || line.packagesAssumed;
  return (
    <span className={styles.price}>
      <span className={styles.priceValue}>
        {estimate ? "circa " : ""}
        {euro(line.estimatedCostCents)}
      </span>
      <span className={styles.note}>
        {line.variableWeight ? `${qtyLabel(line.purchased)} a peso` : line.packages === 1 ? "1\u00a0confezione" : `${line.packages}\u00a0confezioni da ${euro(line.appliedPriceCents)}`}
        {line.appliedPriceCents < line.basePriceCents ? (
          <>
            {" · in offerta, prima "}
            <s>{euro(line.basePriceCents)}</s>
          </>
        ) : null}
        {line.indicativeSource ? " · prezzo indicativo" : ""}
      </span>
    </span>
  );
}

/** What each ingredient needs, what one buys for it and at what price, in groups: to buy, to confirm, at home. */
export function Details({ quote, optionalLineIds, onUndo }: { quote: Quote; optionalLineIds: Set<string>; onUndo: (id: string) => void }) {
  const id = useId();
  const unresolved = new Map<string, UnresolvedReason>();
  for (const u of [...quote.costs.missingPurchase.unresolved, ...quote.costs.fullPurchase.unresolved]) {
    if (!unresolved.has(u.requirementId)) unresolved.set(u.requirementId, u.reason);
  }
  const shown = quote.requirements.flatMap((r) => linesFor(quote, r.requirementId));
  // The same day and source for every price: said once, under the list.
  const seenOnce = shown.length > 0 && new Set(shown.map(seenKey)).size === 1 ? shown[0]! : null;
  const names = new Map(quote.requirements.map((r) => [r.requirementId, r.name]));

  const row = (r: Requirement) => {
    const lines = linesFor(quote, r.requirementId);
    const reason = unresolved.get(r.requirementId);
    const optional = r.lineIds.length > 0 && r.lineIds.every((lineId) => optionalLineIds.has(lineId));
    return (
      <li key={r.requirementId} className={styles.need}>
        <div className={styles.needWhat}>
          <span className={styles.reqName}>{r.name}</span>
          <span className={styles.note}>
            {needLabel(r)}
            {optional ? " · facoltativo" : ""}
          </span>
        </div>
        <div className={styles.needBuy}>
          {lines.map((l) => (
            <span key={l.productId} className={styles.product}>
              {l.productName}
              {/* Many names already end with the size. */}
              {l.productName.includes(l.packageLabel) ? null : <span className={styles.muted}> · {keepUnits(l.packageLabel)}</span>}
              {l.packagesAssumed && perPackage(r) ? <span className={styles.note}>una confezione per ogni {perPackage(r)}: controlla il formato</span> : null}
              {l.requirementIds.length > 1 ? (
                <span className={styles.note}>
                  la stessa confezione serve anche per {l.requirementIds.filter((x) => x !== r.requirementId).map((x) => names.get(x) ?? "un'altra riga").join(", ")}: la paghi una volta
                </span>
              ) : null}
              {l.promotion && l.promotion.status !== "applied" && l.promotion.status !== "not_cheaper" ? <span className={styles.note}>offerta non applicata</span> : null}
              {l.availability === "unavailable" ? <span className={styles.note}>esaurito</span> : null}
              {seenOnce ? null : (
                <span className={`${styles.note} ${l.fresh ? "" : styles.stale}`}>
                  visto il <Seen line={l} />
                  {l.fresh ? "" : ": può essere cambiato"}
                </span>
              )}
            </span>
          ))}
          {lines.length === 0 ? <span className={styles.muted}>{reason ? REASON[reason] : r.status === "available" ? "ce l'hai già" : "nessun prodotto da mostrare"}</span> : null}
          {lines.length > 0 && reason === "unit_not_convertible" ? <span className={styles.note}>{REASON[reason]}</span> : null}
          {r.status === "partial" ? <span className={styles.note}>una parte ce l'hai in dispensa{missingLabel(r)}</span> : null}
          {r.status === "to_confirm" && lines.length > 0 && r.presenceUnknownLotIds.length > 0 ? <span className={styles.note}>ce l'hai in dispensa, ma non sappiamo se basta</span> : null}
          {r.confirmation?.valid ? (
            <Button variant="secondary" className={styles.undo} onClick={() => onUndo(r.requirementId)}>
              Annulla conferma
            </Button>
          ) : null}
        </div>
        <div className={styles.needPrice}>
          {lines.length > 0 ? lines.map((l) => <PriceOf key={l.productId} line={l} />) : r.status === "available" ? null : <span className={styles.muted}>senza prezzo</span>}
        </div>
      </li>
    );
  };

  return (
    <>
      {GROUPS.map((g, i) => {
        const rows = quote.requirements.filter((r) => g.has.includes(groupOf(quote, r)));
        if (rows.length === 0) return null;
        return (
          <section key={g.title} aria-labelledby={`${id}-${i}`} data-counted={g.has.includes("to_buy") || undefined} className={styles.needGroup}>
            <h3 id={`${id}-${i}`} className={styles.subTitle}>
              {g.title}
            </h3>
            {g.hint ? <p className={f.hint}>{g.hint}</p> : null}
            <ul className={styles.needs}>{rows.map(row)}</ul>
          </section>
        );
      })}
      {seenOnce ? (
        <p className={`${f.hint} ${seenOnce.fresh ? "" : styles.stale}`}>
          Prezzi visti il <Seen line={seenOnce} />
          {seenOnce.fresh ? "" : ": possono essere cambiati"}.
        </p>
      ) : null}
    </>
  );
}

/**
 * What the recipe costs at a store: one closed row with the answer or what is missing for it
 * (docs/design.md, «La pagina di una ricetta»). Inside, the result first, then what it depends on.
 */
export function CostPanel({ recipe, target, choices }: { recipe: RecipeDetail; target: string; choices: IngredientChoices }) {
  const me = useQuery(meQuery);
  const access = useAccess();
  const { contexts, contextId, suggested, setContextId } = useStoreChoice();
  const [pantryId, setPantryId] = usePreference("pantryId");
  const [loyalty] = usePreference("loyalty");
  const pantries = useAllPantries();
  const [confirmations, setConfirmations] = useState<Record<string, SufficiencyConfirmation>>({});
  const [budgetText, setBudgetText] = useState("");
  // Open by the person's hand, not by what the field holds: emptying it to retype keeps it open.
  const [budgetOpen, setBudgetOpen] = useState(false);
  const [budgetMode, setBudgetMode] = useState<BudgetMode>("total");
  const [requested, setRequested] = useState(false);
  const ids = { budget: useId(), budgetFields: useId(), details: useId() };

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
          sufficiencyConfirmations: Object.values(confirmations),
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
    staleTime: Infinity,
    gcTime: 5 * 60_000,
    retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 2,
    refetchOnWindowFocus: false,
    placeholderData: keepPreviousData,
  });

  // "Aggiorna stima": recompute with the latest prices and show what changed.
  const before = useRef<{ id: string; cents: number | null } | null>(null);
  const [delta, setDelta] = useState<string | null>(null);
  const q = quote.data;
  useEffect(() => {
    if (!q || !before.current || before.current.id === q.quoteId) return;
    const m = q.costs.missingPurchase;
    const now = m.totalCents ?? m.estimatedTotalCents;
    const prev = before.current.cents;
    before.current = null;
    if (now === null || prev === null) setDelta("Stima aggiornata.");
    else if (now === prev) setDelta("Stima aggiornata: nessuna variazione.");
    else setDelta(`Stima aggiornata: ${now > prev ? "+" : "−"}${euro(Math.abs(now - prev))} rispetto a prima.`);
  }, [q]);
  const refresh = () => {
    if (!q) return;
    const m = q.costs.missingPurchase;
    before.current = { id: q.quoteId, cents: m.totalCents ?? m.estimatedTotalCents };
    setDelta(null);
    void quote.refetch();
  };

  const confirm = (req: Requirement) => (kind: SufficiencyConfirmation["kind"] | null) =>
    setConfirmations((c) => {
      const next = { ...c };
      if (kind === null) delete next[req.requirementId];
      else next[req.requirementId] = { requirementId: req.requirementId, kind, requiredQuantity: req.required, scale: req.scale, packages: packagesNeeded(req) };
      return next;
    });

  const [open, setOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const result = useRef<HTMLDivElement>(null);
  const currentContext = contexts.data?.items.find((c) => c.id === contextId);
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

  const incomplete = q ? Object.values(q.costs).some((m) => m.coverage !== "complete") : false;
  const missingPrices = q ? Object.values(q.costs).some((m) => costGaps(m).prices > 0) : false;
  const budget = q?.budget;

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
            <div className={styles.emptyState}>
              <p>Scegli il negozio dove fai la spesa: i costi si calcolano solo sui prezzi di quel negozio.</p>
              {contexts.isError && !contexts.data ? <ErrorState error={contexts.error} onRetry={() => void contexts.refetch()} /> : null}
            </div>
          ) : toAsk ? (
            <div className={styles.emptyState}>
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
          ) : quote.isError && !q ? (
            <ErrorState error={quote.error} onRetry={() => void quote.refetch()} />
          ) : !q ? (
            <p className={f.hint} role="status">
              Calcolo il costo…
            </p>
          ) : (
            <>
              {incomplete ? (
                <p className={styles.partial} role="status">
                  {missingPrices
                    ? "Possiamo suggerirti il piatto. Per il costo mancano ancora dei prezzi."
                    : "Il costo non è ancora completo: guarda gli ingredienti da confermare."}
                </p>
              ) : null}
              <div className={styles.tiles}>
                {METRICS.map((m, i) => (
                  <MetricTile key={m.key} metric={q.costs[m.key]} title={m.title} hint={m.hint} primary={i === 0} />
                ))}
              </div>

              {budget ? (
                <p className={styles.budgetStatus} data-status={budget.status} role="status">
                  {budget.status === "within"
                    ? `Nel budget: ${euro(budget.totalBudgetCents ?? budget.amountCents)}${budget.mode === "per_person" && budget.people ? ` (${budget.people} persone)` : ""}.`
                    : budget.status === "over"
                      ? `Oltre il budget di ${euro(budget.totalBudgetCents ?? budget.amountCents)}.`
                      : `Budget: non possiamo ancora dirlo${budget.reason ? `. ${budget.reason}` : "."}`}
                </p>
              ) : null}

              <ToConfirm quote={q} onConfirm={confirm} />

              <div className={styles.meta}>
                <p className={f.hint}>
                  Stimato il {observedLabel(q.createdAt, "instant")} · {q.context.storeName ?? "negozio"}
                  {q.context.city ? `, ${q.context.city}` : ""} · {q.context.channel === "online" ? "online" : "in negozio"}
                  {q.pantry ? ` · dispensa «${q.pantry.name}»` : ""}
                </p>
                <Button variant="secondary" className="fill-narrow" onClick={refresh} disabled={quote.isFetching}>
                  {quote.isFetching ? "Aggiorno…" : "Aggiorna stima"}
                </Button>
                {delta ? (
                  <p className={styles.delta} role="status">
                    {delta}
                  </p>
                ) : null}
                {quote.isError ? <ErrorState error={quote.error} /> : null}
              </div>

              <Button
                variant="secondary"
                className={`${styles.opener} fill-narrow`}
                aria-expanded={detailsOpen}
                aria-controls={ids.details}
                onClick={() => setDetailsOpen(!detailsOpen)}
              >
                Dettaglio per ingrediente
                <Icon as={ChevronDown} size={18} className="disclosure-chevron" />
              </Button>
              <div id={ids.details} className={styles.details} hidden={!detailsOpen}>
                <Details quote={q} optionalLineIds={optionalLineIds} onUndo={(id) => setConfirmations(({ [id]: _, ...rest }) => rest)} />
                {q.excluded.length > 0 ? (
                  <p className={f.hint}>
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
                {q.assumptions.length > 0 ? (
                  <ul className={styles.assumptions}>
                    {q.assumptions.map((a) => (
                      <li key={a}>{a}</li>
                    ))}
                  </ul>
                ) : null}
                <p className={f.hint}>I prezzi valgono solo per questo negozio.</p>
                <ButtonLink variant="secondary" to={`/negozi/${q.context.salesContextId}`} className={`${styles.fixPrice} fill-narrow`}>
                  Inserisci o correggi un prezzo
                </ButtonLink>
              </div>
            </>
          )}
        </div>

        <div className={styles.settings}>
          <div className={styles.controls}>
            <Select
              label="Negozio"
              value={contextKnown ? contextId! : ""}
              // "" stays saved: «none» is a choice too.
              onChange={setContextId}
              options={[
                { value: "", label: "Scegli un negozio…" },
                ...(contexts.data?.items ?? []).map((c) => ({
                  value: c.id,
                  label: `${contextName(c)}${c.city ? ` · ${c.city}` : ""}${c.dataMode === "demo" ? " (demo)" : ""}`,
                })),
              ]}
            >
              {suggested ? <p className={f.hint}>{ONLY_STORE_HINT}</p> : null}
            </Select>
            {access === "account" ? (
              <Select
                label="Dispensa"
                value={pantryKnown ? pantryId! : ""}
                onChange={(v) => setPantryId(v || null)}
                options={[{ value: "", label: "Nessuna: compro tutto" }, ...pantries.items.map((p) => ({ value: p.id, label: p.label }))]}
              />
            ) : access === "visitor" ? (
              <SignInHint>Il costo conta tutto da comprare: per togliere quello che hai già in dispensa serve un account.</SignInHint>
            ) : null}
          </div>
          {contextKnown ? null : access === "account" ? (
            <ButtonLink to="/negozi#vicini" variant="secondary" className={`${styles.opener} fill-narrow`}>
              Trova un negozio vicino
            </ButtonLink>
          ) : contexts.data && contexts.data.items.length === 0 ? (
            <ButtonLink to="/negozi" variant="secondary" className={`${styles.opener} fill-narrow`}>
              Aggiungi un negozio
            </ButtonLink>
          ) : null}
          <LoyaltyCheck store={contexts.data?.items.find((c) => c.id === contextId) ?? null} />
          <Button
            variant="secondary"
            className={`${styles.opener} fill-narrow`}
            aria-expanded={budgetOpen}
            aria-controls={ids.budgetFields}
            onClick={() => setBudgetOpen(!budgetOpen)}
          >
            {budgetCents === null ? "Budget" : `Budget: ${euro(budgetCents)} ${budgetMode === "per_person" ? "a persona" : "in totale"}`}
            <Icon as={ChevronDown} size={18} className="disclosure-chevron" />
          </Button>
          <div id={ids.budgetFields} className={styles.budgetFields} hidden={!budgetOpen}>
            <div className={f.field}>
              <label htmlFor={ids.budget} className={f.label}>
                Quanto vuoi spendere (€)
              </label>
              <input
                id={ids.budget}
                className={f.input}
                inputMode="decimal"
                value={budgetText}
                placeholder="es. 10"
                aria-invalid={budgetInvalid}
                onChange={(e) => setBudgetText(e.target.value)}
              />
              {budgetInvalid ? <p className={f.error}>Scrivi una cifra in euro, ad esempio 12,50.</p> : null}
            </div>
            <Select
              label="Il budget è"
              value={budgetMode}
              onChange={(v) => setBudgetMode(v as BudgetMode)}
              options={[
                { value: "total", label: "in totale" },
                { value: "per_person", label: "a persona" },
              ]}
            />
          </div>
        </div>
      </Disclosure>
    </section>
  );
}
