import type { ListPurchasesCreate, ListPurchasesResult, PurchaseBefore, Quantity, ShoppingItem, ShoppingList, Unit } from "@boh/contracts";
import { fromBase, purchaseProposal, toBase, topUpProposal } from "@boh/domain";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type CSSProperties, useId, useState } from "react";
import { Link } from "react-router";
import { Button } from "../../components/ui/Button.tsx";
import { DateField } from "../../components/ui/DateField.tsx";
import { Choice } from "../../components/ui/Segmented.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { useOnline } from "../../lib/online.ts";
import { finishOperation, operationId } from "../../lib/operation.ts";
import { pantryOutlookQuery, queryKeys } from "../../lib/queries.ts";
import { cap, keepUnits } from "../../lib/text.ts";
import f from "../forms.module.css";
import { usePantryOptions } from "../houses/data.ts";
import { housePantryHref } from "../pantry/open.ts";
import { parseAmount, qtyLabel, UNIT_OPTIONS } from "../pricing/format.ts";
import styles from "./lists.module.css";

/**
 * A row that can go into a pantry: an ingredient of the recipes or of «Da ricomprare», not yet in
 * (frigo.md §4.1, §8.2); or one product for several of them, that goes in as the one chosen.
 * Manual rows are notes.
 */
const canAddToPantry = (i: ShoppingItem) => i.origin !== "manual" && !i.addedToPantry && Boolean(i.content?.ingredientId || i.pantryFoods?.length);

/** One product for several ingredients, and the row no longer says which: the panel says why it can't go in. */
const cannotSay = (i: ShoppingItem) => i.origin === "recipe" && !i.addedToPantry && !i.content?.ingredientId && (i.content?.requirementIds.length ?? 0) > 1 && !i.pantryFoods?.length;

/** A row the panel has something to say about: the button that opens it is there for these. */
export const inPurchases = (i: ShoppingItem) => canAddToPantry(i) || cannotSay(i);

interface Draft {
  include: boolean;
  amount: string;
  unit: Unit;
  expiresOn: string;
  /** Of the ingredients of a row bought for several, the one it goes in as. */
  food?: string;
  /** «Prima ne avevi?»; absent: «Non so». */
  before?: PurchaseBefore;
}

const BEFORE: ReadonlyArray<{ value: PurchaseBefore | "unknown"; label: string }> = [
  { value: "finished", label: "Finito" },
  { value: "some", label: "Ancora un po'" },
  { value: "unknown", label: "Non so" },
];

/** What a row bought for several ingredients goes in as: the one chosen, or the one the list proposes. */
const foodOf = (i: ShoppingItem, d: Draft) => i.pantryFoods?.find((x) => x.ingredientId === d.food) ?? i.pantryFoods?.[0];

/** The proposed amount as the fields show it: «1,5» and a unit of the menu. */
function fieldsOf(q: Quantity | null, fallback: Quantity | null): { amount: string; unit: Unit } {
  // Empty, but in the row's own unit: eggs are counted in pieces.
  if (!q) return { amount: "", unit: fallback ? fromBase(toBase(fallback)).unit : "g" };
  const shown = UNIT_OPTIONS.some((o) => o.value === q.unit) ? q : fromBase(toBase(q));
  return { amount: shown.value.replace(".", ","), unit: shown.unit };
}

/**
 * What goes in by default: the whole packages; with something to top up («da integrare»), that too,
 * or that alone when what was bought before is already in a pantry.
 */
const proposedOf = (i: ShoppingItem): Quantity | null => (i.topUp ? topUpProposal(i.content, i.topUp, i.boughtInPantry !== false) : purchaseProposal(i.content).quantity);

/** A row as the panel proposes it, before anybody touches it. */
const draftFor = (i: ShoppingItem, include: boolean): Draft => ({ include, ...fieldsOf(proposedOf(i), i.content?.required ?? null), expiresOn: "" });

/** «1 × 500 g · ne servivano 300 g»: what the list chose to buy and what the recipes needed. */
function boughtText(item: ShoppingItem): string | null {
  const topUp = item.topUp ? `da integrare: ${qtyLabel(item.topUp)}` : null;
  if (topUp && item.boughtInPantry !== false) return topUp;
  const p = purchaseProposal(item.content);
  const product = item.content?.product;
  const parts = [
    product ? `${product.packages} × ${keepUnits(product.packageLabel)}` : null,
    p.needed ? (item.origin === "restock" ? `da ricomprare: ${qtyLabel(p.needed)}` : `ne servivano ${qtyLabel(p.needed)}`) : item.origin === "restock" ? "da ricomprare" : null,
    topUp,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

const SCOPE = (listId: string) => `list-purchases:${listId}`;

/**
 * «Aggiungi gli acquisti alla dispensa» (docs/algoritmi/frigo.md §4.1, spesa.md §5.5): right
 * in the page, not a dialog. The ticked rows are chosen, with the whole packages the list
 * proposed; each amount can be changed, or left empty for «c'è, non so quanto», never zero.
 * A date is optional: the one printed on the package. The pantry is one the list may use
 * (condivisione.md §7.4). One press is one purchase, sent once (spec §21.5).
 */
export function PurchasesPanel({
  list,
  isChecked,
  onClose,
  onDone,
}: {
  list: ShoppingList;
  /** The tick as the page shows it, offline queue included. */
  isChecked: (i: ShoppingItem) => boolean;
  onClose: () => void;
  /** `foods`: by row, the name of the ingredient chosen for one bought for several. */
  onDone: (result: ListPurchasesResult, pantryName: string, foods: Record<string, string>) => void;
}) {
  const qc = useQueryClient();
  const online = useOnline();
  const ids = { pantry: useId(), title: useId() };
  const pantries = usePantryOptions(list.owner);
  const eligible = list.items.filter(canAddToPantry);
  const ticked = eligible.filter(isChecked);
  const unticked = eligible.filter((i) => !isChecked(i));
  const unknown = list.items.filter(cannotSay);
  const already = list.items.filter((i) => i.addedToPantry);
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() =>
    Object.fromEntries(eligible.map((i) => [i.id, draftFor(i, isChecked(i))])),
  );
  const [chosenPantry, setPantry] = useState<string | null>(null);
  const pantryId = chosenPantry ?? (pantries.some((p) => p.value === list.context.pantryId) ? list.context.pantryId : (pantries[0]?.value ?? null));
  const [failed, setFailed] = useState<string | null>(null);
  // «Prima ne avevi?» is only for the staples of the pantry chosen, and not when it already knows
  // they were finished (frigo.md §4.1). Without the answer the panel works the same.
  const outlook = useQuery({ ...pantryOutlookQuery(pantryId ?? ""), enabled: Boolean(pantryId) }).data;
  const knownGone = new Set(outlook?.restock.filter((r) => r.reason === "finished" || r.reason === "discarded").map((r) => r.ingredient.id));
  const askBefore = new Set(outlook?.staples.map((x) => x.ingredient.id).filter((id) => !knownGone.has(id)));
  const asksBefore = (i: ShoppingItem, d: Draft) => askBefore.has(foodOf(i, d)?.ingredientId ?? i.content?.ingredientId ?? "");

  // A row that came while the panel was open (another phone, a recalculation) has no draft yet: it is
  // proposed like the others, but nobody has chosen it.
  const draftOf = (i: ShoppingItem) => drafts[i.id] ?? draftFor(i, false);
  const edit = (i: ShoppingItem, patch: Partial<Draft>) => setDrafts((d) => ({ ...d, [i.id]: { ...(d[i.id] ?? draftFor(i, false)), ...patch } }));
  const chosen = eligible.filter((i) => draftOf(i).include);
  const invalid = chosen.filter((i) => draftOf(i).amount.trim() !== "" && parseAmount(draftOf(i).amount) === null);

  const add = useMutation({
    mutationFn: ({ body }: { body: Omit<ListPurchasesCreate, "operationId">; foods: Record<string, string> }) =>
      api<ListPurchasesResult>(`/shopping-lists/${list.id}/purchases`, { method: "POST", body: { ...body, operationId: operationId(SCOPE(list.id)) } }),
    onSuccess: (r, { foods }) => {
      finishOperation(SCOPE(list.id));
      qc.setQueryData(queryKeys.list(list.id), r.list);
      void qc.invalidateQueries({ queryKey: queryKeys.pantries });
      void qc.invalidateQueries({ queryKey: queryKeys.quotes });
      onDone(r, pantries.find((p) => p.value === r.pantryId)?.label ?? "", foods);
    },
    onError: (err) => {
      const code = err instanceof ApiError ? err.code : null;
      // Already recorded with other rows (an answer lost on the way), or the list changed: the
      // next press starts fresh, and the list shows what is true.
      if (code === "IDEMPOTENCY_CONFLICT" || (err instanceof ApiError && err.status === 404)) {
        finishOperation(SCOPE(list.id));
        void qc.invalidateQueries({ queryKey: queryKeys.list(list.id) });
      }
      setFailed(
        code === "IDEMPOTENCY_CONFLICT"
          ? "Questi acquisti erano già stati registrati: abbiamo ricaricato la lista."
          : err instanceof ApiError && err.status === 404
            ? "La lista o la dispensa sono cambiate: abbiamo ricaricato la lista, riprova."
            : (err as Error).message,
      );
    },
  });

  const submit = () => {
    if (add.isPending || !pantryId || chosen.length === 0 || invalid.length > 0) return;
    setFailed(null);
    const foods: Record<string, string> = {};
    const lines = chosen.map((i) => {
      const d = draftOf(i);
      const value = parseAmount(d.amount);
      const food = foodOf(i, d);
      if (food) foods[i.id] = food.name;
      return { itemId: i.id, quantity: value ? { value, unit: d.unit } : null, expiresOn: d.expiresOn || null, ...(food ? { ingredientId: food.ingredientId } : {}), ...(d.before && asksBefore(i, d) ? { before: d.before } : {}) };
    });
    add.mutate({ body: { pantryId, lines }, foods });
  };

  const row = (i: ShoppingItem) => {
    const d = draftOf(i);
    const bought = boughtText(i);
    const bad = d.include && d.amount.trim() !== "" && parseAmount(d.amount) === null;
    const foods = i.pantryFoods ?? [];
    const food = foodOf(i, d);
    const zero = bad && /^0+([.,]0*)?$/.test(d.amount.trim());
    return (
      <li key={i.id} className={styles.purchaseRow}>
        <label className={styles.purchaseHead}>
          <input type="checkbox" className={styles.checkbox} checked={d.include} onChange={(e) => edit(i, { include: e.target.checked })} />
          <span>
            <span className={styles.itemName}>{cap(i.name)}</span>
            {bought ? <span className={`${styles.purchaseMeta} ${styles.muted}`}>{bought}</span> : null}
          </span>
        </label>
        {d.include ? (
          <div className={styles.purchaseFields}>
            {food ? (
              <div className={styles.foodPick}>
                {foods.length > 1 ? (
                  <Choice label="In dispensa va come" value={food.ingredientId} onChange={(v) => edit(i, { food: v })} options={foods.map((x) => ({ value: x.ingredientId, label: cap(x.name) }))} />
                ) : (
                  <p className={f.hint}>In dispensa va come «{cap(food.name)}».</p>
                )}
              </div>
            ) : null}
            <div className={`${f.field} ${styles.amountField}`}>
              <label htmlFor={`${i.id}-amount`} className={f.label}>
                Quanto ne hai preso
              </label>
              <input
                id={`${i.id}-amount`}
                className={f.input}
                inputMode="decimal"
                value={d.amount}
                placeholder="non so quanto"
                aria-invalid={bad || undefined}
                aria-describedby={bad ? `${i.id}-amount-error` : undefined}
                onChange={(e) => edit(i, { amount: e.target.value })}
              />
              {bad ? (
                <p id={`${i.id}-amount-error`} className={f.error}>
                  {zero ? "Zero no: se non sai quanto, lascia vuoto." : "Scrivi un numero, ad esempio 500, o lascia vuoto."}
                </p>
              ) : null}
            </div>
            <Select label="Unità" value={d.unit} onChange={(v) => edit(i, { unit: v as Unit })} options={UNIT_OPTIONS} className={styles.unitPick} />
            <DateField label="Scade il (facoltativo)" value={d.expiresOn} onChange={(v) => edit(i, { expiresOn: v })} clearable className={styles.dateField} />
            {asksBefore(i, d) ? (
              <div className={styles.foodPick}>
                <Choice label="Prima ne avevi?" value={d.before ?? "unknown"} onChange={(v) => edit(i, { before: v === "unknown" ? undefined : (v as PurchaseBefore) })} options={BEFORE} />
              </div>
            ) : null}
          </div>
        ) : null}
      </li>
    );
  };

  return (
    <section className={styles.purchases} aria-labelledby={ids.title}>
      <h2 id={ids.title} className={styles.purchasesTitle}>
        Cosa hai comprato
      </h2>
      <p className={f.hint}>
        In dispensa vanno le confezioni intere che hai preso, non solo quello che serviva alle ricette. Correggi le quantità se hai preso altro; se non sai quanto, lascia vuoto.
        {list.owner.kind === "house" ? " Ogni riga entra una volta sola, anche se qualcun altro in casa preme dopo di te." : null}
      </p>

      {pantries.length === 0 ? (
        <p className={f.hint}>
          {list.owner.kind === "house" ? "La casa non ha ancora una dispensa: " : "Non hai ancora una dispensa: "}
          <Link to={list.owner.kind === "house" ? housePantryHref(list.owner.houseId) : "/dispense"}>creane una</Link>, poi torna qui.
        </p>
      ) : (
        <Select label="In quale dispensa" value={pantryId ?? ""} onChange={setPantry} options={pantries} className={styles.pantryPick} />
      )}

      {eligible.length === 0 && unknown.length === 0 ? <p className={f.hint}>Non c'è niente da aggiungere: le righe degli ingredienti sono già in dispensa.</p> : null}
      {ticked.length > 0 ? <ul className={styles.purchaseList}>{ticked.map(row)}</ul> : null}
      {unticked.length > 0 ? (
        <>
          <h3 className={styles.purchasesSub}>{ticked.length > 0 ? "Non spuntate" : "Righe della lista"}</h3>
          {ticked.length === 0 ? <p className={f.hint}>Non hai spuntato niente: scegli tu cosa hai preso.</p> : null}
          <ul className={styles.purchaseList}>{unticked.map(row)}</ul>
        </>
      ) : null}
      {unknown.length > 0 ? (
        <>
          <h3 className={styles.purchasesSub}>Da aggiungere a mano</h3>
          <ul className={styles.purchaseList}>
            {unknown.map((i) => (
              <li key={i.id} className={styles.purchaseRow}>
                <span className={styles.itemName}>{cap(i.name)}</span>
                <p className={f.hint}>Vale per più ingredienti, ma non riusciamo a dire quali: aggiungili tu dalla pagina della dispensa.</p>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {already.length > 0 ? (
        <p className={`${f.hint} ${styles.purchaseDone}`}>
          <strong>Già in dispensa:</strong> {already.map((i) => cap(i.name)).join(", ")}.
        </p>
      ) : null}

      <div className="fill-rows" style={{ "--side-by-side": "18.5rem" } as CSSProperties}>
        {/* aria-disabled while sending: the button keeps focus. */}
        <Button onClick={submit} disabled={!online || !pantryId || chosen.length === 0 || invalid.length > 0} aria-disabled={add.isPending || undefined}>
          {add.isPending ? "Aggiungo…" : chosen.length === 1 ? "Aggiungi 1 acquisto" : `Aggiungi ${chosen.length} acquisti`}
        </Button>
        <Button variant="secondary" onClick={onClose}>
          Annulla
        </Button>
      </div>
      {!online ? <p className={f.hint}>Senza rete non si aggiunge niente: riprova quando torna.</p> : null}
      {failed ? (
        <p className={f.error} role="alert">
          {failed}
        </p>
      ) : null}
    </section>
  );
}

/** What the page says after the purchases went in. */
export function purchasesMessage(r: ListPurchasesResult, list: ShoppingList, pantryName: string, foods: Record<string, string> = {}): string {
  const rowName = (id: string) => cap(list.items.find((i) => i.id === id)?.name ?? "");
  // Of a row bought for several ingredients, the one that went in.
  const name = (id: string) => cap(foods[id] ?? rowName(id));
  const where = pantryName ? ` nella dispensa «${pantryName}»` : " in dispensa";
  const added = r.added.length === 1 ? `${name(r.added[0]!)} è${where}.` : r.added.length > 1 ? `${r.added.length} acquisti sono${where}: ${r.added.map(name).join(", ")}.` : "";
  // Another phone or another member: the same words for both.
  const before = r.alreadyAdded.length ? ` Erano già in dispensa: ${r.alreadyAdded.map(rowName).join(", ")}.` : "";
  if (!added) return `Era già tutto${where}: non abbiamo aggiunto niente.`;
  return `${added}${before}`;
}
