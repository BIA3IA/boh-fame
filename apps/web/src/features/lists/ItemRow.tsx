import type { Department, ItemPatch, ManualItemRecipe, ShoppingItem } from "@boh/contracts";
import { CookingPot, Ellipsis, Pencil, Trash2 } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { Badge } from "../../components/ui/Page.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { cap, keepDots } from "../../lib/text.ts";
import f from "../forms.module.css";
import { euro, parseEuroToCents, qtyLabel } from "../pricing/format.ts";
import { PriceCredit } from "../pricing/PriceCredit.tsx";
import { authorLabel, whenLabel } from "../houses/data.ts";
import { canChangeProduct, ChangeProduct } from "./ChangeProduct.tsx";
import { PantryQuestion } from "./PantryCheck.tsx";
import { insteadText } from "../pricing/labels.ts";
import { asksPantry, choiceText, costText, DEPARTMENT_OPTIONS, needText, offerText, ONE_LINE, productParts, productText, recipeOptions, recipesOf, recipesText, restockText, rowReason } from "./text.ts";
import styles from "./lists.module.css";

/** What was touched in the form of a row, and not saved yet. */
export type RowDraft = { quantity?: string; note?: string; department?: Department; paid?: string; recipe?: string };

export function ItemRow({
  item,
  checked,
  pending,
  showRecipes,
  within = null,
  onCheck,
  onPatch,
  onDelete,
  canRemove = false,
  recipes = [],
  busy,
  canEditDepartment = true,
  locked = false,
  shared = false,
  house = false,
  productsOf = null,
  notice = null,
  reserved = null,
  compact = false,
  creditBelow = false,
  hidden = false,
  drafts = null,
  again = false,
}: {
  item: ShoppingItem;
  checked: boolean;
  pending: boolean;
  /** The list has more than one recipe: each row says which ones it is for. */
  showRecipes: boolean;
  /** The recipe whose card the row is in, which already names it: only the others are said. */
  within?: string | null;
  onCheck: (checked: boolean) => void;
  onPatch: (patch: Omit<ItemPatch, "expectedVersion">) => Promise<unknown>;
  /** A row nobody's recipe asks for goes for good. */
  onDelete: (() => void) | null;
  /** What a recipe asks for can be taken off the list, and put back (`RemovedRows`). */
  canRemove?: boolean;
  /** The recipes of the list, for a row written by hand to be of one of them. */
  recipes?: ManualItemRecipe[];
  /** This row can't be changed right now (being removed, or the list is closed). */
  busy: boolean;
  /** Shared room lists: only the host changes the structure (spec §15.4). */
  canEditDepartment?: boolean;
  /** The list is closed: ticks included. */
  locked?: boolean;
  /** A room's list: made of what everybody brings, not of one pantry. */
  shared?: boolean;
  /** A house's list: its choices of products are of everybody in it. */
  house?: boolean;
  /** The list whose store says what else this row could be; null where products can't be changed. */
  productsOf?: string | null;
  /** What happened to this row's tick (`RowNotice`), under its text. */
  notice?: ReactNode;
  /** `reservedText`: what is at home for other meals. */
  reserved?: string | null;
  /**
   * The shopping list: at a glance only the name, how much to buy, for which recipes, its price and
   * what asks for something; the rest is in the panel the «…» button opens, over the form.
   */
  compact?: boolean;
  /** The source of the price is said once under the list, the same for every row. */
  creditBelow?: boolean;
  /** Out of sight for now («N prodotti senza prezzo»), with what was being written in it kept. */
  hidden?: boolean;
  /** Where the page keeps what is being written in its rows: seen by recipe instead of by aisle, they are other rows. */
  drafts?: Map<string, RowDraft> | null;
  /** The same food is above too, under another recipe: what was left written opens there. */
  again?: boolean;
}) {
  const id = useId();
  // Only what was touched here. The rest is read from the row, and is not sent: someone else may have
  // written it meanwhile, and saving a price must not take their note away.
  const [written, setWritten] = useState<RowDraft>(() => (again ? {} : (drafts?.get(item.id) ?? {})));
  const write = (change: typeof written) => setWritten((now) => ({ ...now, ...change }));
  const unsaved = Object.keys(written).length > 0;
  const [editing, setEditing] = useState(unsaved);
  const kept = useRef(unsaved);
  useEffect(() => {
    if (unsaved) drafts?.set(item.id, written);
    else if (kept.current) drafts?.delete(item.id);
    kept.current = unsaved;
  }, [drafts, item.id, unsaved, written]);
  // For the answer to a save, which comes back to an older render.
  const latest = useRef(written);
  useEffect(() => {
    latest.current = written;
  }, [written]);
  const note = written.note ?? item.note ?? "";
  // The amount of what a recipe or the pantry asks for is theirs; of a row written by hand it is only this one.
  const canSayHowMuch = item.origin === "manual" && canEditDepartment;
  const quantity = written.quantity ?? item.quantityText ?? "";
  // Changed by whoever changes its amount. One that left the list meanwhile is no choice any more.
  const recipe = [written.recipe, item.forRecipe?.recipeId].find((r) => r === "" || recipes.some((x) => x.recipeId === r)) ?? "";
  const department = written.department ?? item.department;
  const paid = written.paid ?? (item.paidCents !== null ? (item.paidCents / 100).toFixed(2).replace(".", ",") : "");
  // Saving and its error belong to this row: on a phone the top of the page is far away.
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  // The form goes when the list closes under it, and with it the focus (it falls on the page): back to the
  // button that opened it. Whoever is somewhere else keeps their place.
  useEffect(() => {
    const lost = !document.activeElement || document.activeElement === document.body;
    if (locked && editing && lost) moreButton.current?.focus({ preventScroll: true });
  }, [locked, editing]);
  // «Scrivi il prezzo» opens the panel on its field.
  const toPaid = useRef(false);
  useEffect(() => {
    if (editing && toPaid.current) document.getElementById(`${id}-paid`)?.focus();
    toPaid.current = false;
  }, [editing, id]);
  const paidInvalid = paid.trim() !== "" && parseEuroToCents(paid) === null;
  const product = productText(item);
  const productHere = productParts(item);
  const need = needText(item);
  const asWritten = item.content?.recipes.filter((r) => r.asWritten) ?? [];
  const cost = costText(item);
  const choice = choiceText(item, house);
  const offer = item.content?.product ? offerText(item.content.product) : null;
  const instead = insteadText(item.content?.product?.substitutes, item.content?.requirementIds.length);
  const restock = restockText(item);
  const reason = rowReason(item);
  const notNeeded = item.state === "not_needed";
  const question = asksPantry(item, checked);
  const recipesSaid = recipesText(item);
  // Never cut nor counted: whoever is shopping reads which ones they are (the owner's choice).
  // Of what was added by hand it was said on purpose: with one recipe too.
  const named = (showRecipes || !!item.forRecipe) && !notNeeded;
  const recipesHere = named ? recipesOf(item).filter((r) => r.recipeId !== within) : [];
  // «Da comprare» was a tap: so is changing one's mind, until it is in the cart.
  const canSayHave = item.content?.pantryCheck?.answer === "buy" && !notNeeded && !checked && !item.checked && !item.addedToPantry;
  // No price from the store: the one written by hand takes its place, or the button to write it.
  const unpriced = item.content !== null && !item.content.product && !notNeeded && item.content.uncertainty !== "in_other_package";
  const takeOff = () => {
    if (onDelete) return onDelete();
    setSaving(true);
    setSaveError(null);
    onPatch({ removed: true })
      .catch((err: unknown) => setSaveError(err instanceof Error ? err.message : "Non siamo riusciti a toglierla: riprova."))
      .finally(() => setSaving(false));
  };
  const save = (more: Pick<ItemPatch, "pantryAnswer"> = {}) => {
    setSaving(true);
    setSaveError(null);
    const sent = written;
    onPatch({
      ...(written.quantity !== undefined && canSayHowMuch ? { quantityText: quantity.trim() || null } : {}),
      ...(written.recipe !== undefined && canSayHowMuch ? { recipeId: recipe || null } : {}),
      ...(written.note !== undefined ? { note: note.trim() || null } : {}),
      ...(written.department !== undefined && canEditDepartment ? { department } : {}),
      ...(written.paid !== undefined ? { paidCents: paid.trim() ? parseEuroToCents(paid) : null } : {}),
      ...more,
    })
      .then(() => {
        // What was typed while it was being saved is still to save: the form stays open with it.
        const left = Object.entries(latest.current).filter(([field, value]) => value !== sent[field as keyof typeof sent]);
        setWritten(Object.fromEntries(left));
        // The form goes, and the focus with it if it was there: back to what opens it.
        if (left.length === 0 && document.getElementById(`${id}-edit`)?.contains(document.activeElement)) moreButton.current?.focus({ preventScroll: true });
        setEditing(left.length > 0);
      })
      .catch((err: unknown) => setSaveError(err instanceof Error ? err.message : "Non siamo riusciti a salvare: riprova."))
      .finally(() => setSaving(false));
  };

  const credit =
    item.content?.product?.attribution && !creditBelow ? (
      <span className={styles.muted}>
        <PriceCredit attribution={item.content.product.attribution} prefix="prezzo da " />
      </span>
    ) : null;
  // What is worth reading, not acting on: in the row, or in its panel when `compact`.
  const facts = (
    <>
      {/* The row of a phone may have cut it. */}
      {compact && product && product.length > ONE_LINE ? <span className={styles.phoneOnly}>{keepDots(product)}</span> : null}
      {restock ? <span className={styles.muted}>{keepDots(restock)}</span> : null}
      {need && (!compact || product) ? <span className={styles.muted}>{keepDots(need)}</span> : null}
      {reserved && !notNeeded ? <span className={styles.muted}>{reserved}</span> : null}
      {offer && !notNeeded && !compact ? <span className={styles.muted}>{offer}</span> : null}
      {choice && !notNeeded && !compact ? <span className={styles.muted}>{keepDots(choice)}</span> : null}
      {/* Unless the row already names them. */}
      {(compact || showRecipes) && recipesSaid && !named ? <span className={styles.muted}>{recipesSaid}</span> : null}
      {reason?.kind === "price" && !notNeeded ? <span className={styles.muted}>{reason.text}</span> : null}
      {asWritten.length > 0 && !notNeeded ? (
        <span className={styles.warn}>dosi scritte in {asWritten.map((r) => `«${r.title}»`).join(", ")}: non dice per quante persone è</span>
      ) : null}
      {item.origin === "manual" ? (
        <span className={styles.muted}>{item.addedBy ? `aggiunta a mano da ${authorLabel(item.addedBy)}` : "aggiunta a mano"}</span>
      ) : null}
    </>
  );
  const ticked =
    !pending && item.checkedBy ? (
      // House lists say who ticked, so two people in different aisles see what happened (§10.1).
      <span className={styles.muted}>
        {item.checked
          ? `spuntata da ${authorLabel(item.checkedBy)}${item.checkedAt ? ` ${whenLabel(item.checkedAt)}` : ""}`
          : `spunta tolta da ${authorLabel(item.checkedBy)}`}
      </span>
    ) : null;
  const paidText = item.paidCents !== null ? <span className={styles.muted}>pagato {euro(item.paidCents)}</span> : null;

  return (
    <li className={styles.item} data-checked={checked || undefined} data-pending={pending || undefined} data-item={item.id} hidden={hidden}>
      <div className={styles.itemMain}>
        <input
          id={`${id}-check`}
          type="checkbox"
          className={styles.checkbox}
          checked={checked}
          // Not `disabled`: that would drop the focus of whoever is on it when the room closes.
          aria-disabled={locked || undefined}
          onChange={(e) => (locked ? undefined : onCheck(e.target.checked))}
          aria-describedby={`${id}-detail`}
        />
        <label htmlFor={`${id}-check`} className={styles.itemLabel}>
          <span className={styles.itemName}>{cap(item.name)}</span>
          {/* Under the name, not beside the price: there it left the text one or two words a line. */}
          {item.topUp ? (
            <span className={styles.itemTopUp}>
              <Badge tone="warning">da integrare +{qtyLabel(item.topUp)}</Badge>
            </span>
          ) : null}
          <span id={`${id}-detail`} className={styles.itemDetail}>
            {/* Without a product, what is needed is how much to buy. */}
            {productHere ? (
              // Cut only where the details have it whole.
              <span className={compact ? styles.productLine : undefined}>
                <span>{keepDots(productHere.name)}</span>
                <span>{keepDots(productHere.pack)}</span>
              </span>
            ) : compact && need ? <span>{keepDots(need)}</span> : null}
            {credit}
            {compact ? null : facts}
            {/* What happened to the row stays in sight: in the pantry already, who ticked it. */}
            {item.addedToPantry ? (
              <span className={styles.muted}>{item.addedToPantry.by ? `messa in dispensa da ${authorLabel(item.addedToPantry.by)}` : "in dispensa"}</span>
            ) : null}
            {offer && !notNeeded && compact ? <span className={styles.muted}>{offer}</span> : null}
            {/* «La tua marca qui non c'è…»: it changes what goes in the cart, so it stays in sight. */}
            {choice && !notNeeded && compact ? <span className={styles.muted}>{keepDots(choice)}</span> : null}
            {/* Another food instead of the one asked for: never only in the details. */}
            {instead && !notNeeded ? <span className={styles.warn}>{instead}</span> : null}
            {reason && reason.kind !== "price" && !question && !notNeeded ? <span className={reason.kind === "check" ? styles.warn : styles.muted}>{reason.text}</span> : null}
            {recipesHere.length > 0 ? (
              <span className={styles.rowRecipes}>
                {recipesHere.map((r, n) => (
                  <span key={r.recipeId}>
                    <Icon as={CookingPot} size={16} />
                    <span>
                      <span className={within && n === 0 ? undefined : "visually-hidden"}>{n > 0 ? ", " : within ? "anche per " : "per "}</span>
                      {r.title}
                    </span>
                  </span>
                ))}
              </span>
            ) : null}
            {item.note ? <span className={styles.note}>«{item.note}»</span> : null}
            {compact ? null : paidText}
            {pending ? <span className={styles.warn}>non ancora salvata</span> : ticked}
          </span>
        </label>
        <div className={styles.itemSide}>
          {cost && !notNeeded ? <span className={styles.itemCost}>{cost}</span> : null}
          {unpriced && item.paidCents !== null ? <span className={styles.itemCost}>{euro(item.paidCents)}</span> : null}
          {unpriced && item.paidCents === null && !locked && !question ? (
            <Button
              variant="secondary"
              className={styles.writePrice}
              aria-label={`Scrivi il prezzo di ${item.name}`}
              onClick={() => {
                if (editing) return document.getElementById(`${id}-paid`)?.focus();
                toPaid.current = true;
                setSaveError(null);
                setEditing(true);
              }}
            >
              {/* On a phone the pencil says «scrivi» and the sign what: the words are the food's. */}
              <Icon as={Pencil} size={16} />
              <span className={styles.writePriceLong}>Scrivi il prezzo</span>
              <span className={styles.writePriceShort}>€</span>
            </Button>
          ) : null}
          <button
            ref={moreButton}
            type="button"
            className={styles.more}
            aria-expanded={editing}
            aria-controls={`${id}-edit`}
            aria-label={compact ? `Dettagli di ${item.name}` : `Modifica ${item.name}`}
            onClick={() => {
              setSaveError(null);
              setEditing((v) => !v);
            }}
          >
            <Icon as={Ellipsis} />
          </button>
        </div>
      </div>
      {notice}
      {question ? <PantryQuestion item={item} shared={shared} busy={busy || locked} onPatch={onPatch} /> : null}
      {item.toCheck && !notNeeded ? (
        <div className={styles.toCheck}>
          <span>Controlla se basta per tutti i pasti.</span>
          <Button
            variant="secondary"
            aria-label={`Basta così: ${item.name}`}
            disabled={busy || saving}
            onClick={() => {
              setSaving(true);
              setSaveError(null);
              onPatch({ enough: true })
                // The button goes with the question.
                .then(() => document.getElementById(`${id}-check`)?.focus())
                .catch((err: unknown) => setSaveError(err instanceof Error ? err.message : "Non siamo riusciti a salvare: riprova."))
                .finally(() => setSaving(false));
            }}
          >
            Basta così
          </Button>
          {saveError && !editing ? <span role="alert" className={styles.warn}>{saveError}</span> : null}
        </div>
      ) : null}
      {editing && locked ? (
        // The list was closed while this was open, or it is read-only: say why there is nothing to save.
        <p id={`${id}-edit`} className={`${f.hint} ${styles.itemClosed}`} role="note">
          La stanza non è più aperta: la lista non si può più cambiare.
          {unsaved ? " Quello che avevi scritto qui non è stato salvato." : ""}
          {compact ? (
            <span className={`${styles.itemDetail} ${styles.itemFacts}`}>
              {facts}
              {paidText}
            </span>
          ) : null}
        </p>
      ) : editing ? (
        <form
          id={`${id}-edit`}
          className={styles.itemEdit}
          onSubmit={(e) => {
            e.preventDefault();
            if (paidInvalid || saving) return;
            if (!unsaved) return setEditing(false);
            save();
          }}
        >
          {compact ? (
            <p className={`${styles.itemDetail} ${styles.itemFacts}`}>
              {facts}
              {paidText}
            </p>
          ) : null}
          {onDelete || (canRemove && !checked) ? (
            <div className={styles.takeOff}>
              <Button variant="danger" onClick={takeOff} disabled={busy || saving}>
                <Icon as={Trash2} size={18} /> Togli dalla lista
              </Button>
            </div>
          ) : canRemove ? (
            <p className={`${f.hint} ${styles.takeOff}`}>È già nel carrello: per toglierla dalla lista, togli prima la spunta.</p>
          ) : null}
          {productsOf && canChangeProduct(item, checked) ? <ChangeProduct item={item} listId={productsOf} house={house} disabled={busy || saving} /> : null}
          {canSayHowMuch ? (
            <div className={f.field}>
              <label className={f.label} htmlFor={`${id}-quantity`}>
                Quanto
              </label>
              <input id={`${id}-quantity`} className={f.input} value={quantity} maxLength={40} onChange={(e) => write({ quantity: e.target.value })} placeholder="es. 2 pacchi" />
            </div>
          ) : null}
          {canSayHowMuch && recipes.length > 0 ? <Select label="Per quale ricetta" value={recipe} onChange={(v) => write({ recipe: v })} options={recipeOptions(recipes)} /> : null}
          <div className={f.field}>
            <label className={f.label} htmlFor={`${id}-note`}>
              Nota
            </label>
            <input id={`${id}-note`} className={f.input} value={note} maxLength={500} onChange={(e) => write({ note: e.target.value })} placeholder="es. quella integrale" />
          </div>
          {canEditDepartment ? (
            <Select
              label="Reparto"
              value={department}
              onChange={(v) => write({ department: v as Department })}
              options={DEPARTMENT_OPTIONS}
            />
          ) : null}
          <div className={f.field}>
            <label className={f.label} htmlFor={`${id}-paid`}>
              Prezzo pagato (facoltativo, €)
            </label>
            <input id={`${id}-paid`} className={f.input} inputMode="decimal" value={paid} aria-invalid={paidInvalid} onChange={(e) => write({ paid: e.target.value })} />
            <p className={f.hint}>Resta nella lista: non cambia i prezzi del negozio.</p>
          </div>
          <div className={f.actions}>
            {/* aria-disabled while saving: the button keeps focus. */}
            <Button type="submit" disabled={busy || paidInvalid} aria-disabled={saving || undefined}>
              {saving ? "Salvo…" : "Salva"}
            </Button>
            {/* While saving the form stays open, so its answer (or error) is seen here. */}
            <Button
              variant="secondary"
              disabled={saving}
              onClick={() => {
                setSaveError(null);
                setWritten({});
                setEditing(false);
              }}
            >
              Annulla
            </Button>
            {canSayHave ? (
              <Button variant="secondary" disabled={busy || saving || paidInvalid} onClick={() => save({ pantryAnswer: "have" })}>
                C'è già
              </Button>
            ) : null}
          </div>
          {saveError ? (
            <p className={f.error} role="alert">
              {saveError}
            </p>
          ) : null}
        </form>
      ) : null}
    </li>
  );
}
