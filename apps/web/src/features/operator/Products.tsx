import { OPERATOR_QUEUE_PAGE, type IngredientRef, type OperatorProductMatchRequest, type ProductDoubt, type ProductLinkItem, type ProductReviewItem } from "@boh/contracts";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState, type ReactNode } from "react";
import { IngredientPicker } from "../../components/ingredients/IngredientPicker.tsx";
import { Button } from "../../components/ui/Button.tsx";
import { Disclosure } from "../../components/ui/Disclosure.tsx";
import { ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api } from "../../lib/api.ts";
import { useDebounced } from "../../lib/hooks.ts";
import { operatorProductLinksQuery, queryKeys } from "../../lib/queries.ts";
import f from "../forms.module.css";
import { More } from "../../components/ui/More.tsx";
import { OutcomeRows, type RowOutcome } from "./Outcome.tsx";
import { RowError } from "./RowError.tsx";
import styles from "./OperatorCatalog.module.css";

/** Why the name of a product is not enough to link it to this food (docs/algoritmi/prodotti.md §2). */
const PRODUCT_DOUBT_LABELS: Record<ProductDoubt, string> = {
  same_name: "il nome è lo stesso, ma chi carica ha mandato una chiave sconosciuta",
  extra_words: "il nome dice anche altro",
  generic_name: "nel negozio il nome può voler dire altro",
  several_foods: "il nome va bene per più alimenti",
  form_unknown: "non si capisce se è fresco, secco o in scatola",
  unit: "la confezione è misurata in un altro modo",
  pack_size: "la confezione è insolita per questo alimento",
  brand_unknown: "la marca non è tra quelle note per questo alimento",
  brand_missing: "chi ha caricato il prodotto non ha detto la marca",
  allergens: "il nome dice allergeni diversi",
  similar_name: "il nome è solo simile",
};

type Product = Pick<ProductReviewItem, "productId" | "name" | "brand" | "packageLabel" | "stores">;

/** A loaded product and its food: one proposed, one from the catalogue, or none. */
function ProductRow({ item, linkedTo, proposed = [], children, onDone }: {
  item: Product;
  /** The food its name gave it, for a link to correct. */
  linkedTo?: IngredientRef;
  proposed?: readonly IngredientRef[];
  /** What is known of its food. */
  children?: ReactNode;
  onDone: (text: string) => void;
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<IngredientRef | null>(null);
  const settle = useMutation({
    mutationFn: (food: IngredientRef | null) =>
      api(`/operator/catalog/products/${item.productId}/match`, {
        method: "PUT",
        body: { ingredientId: food?.id ?? null, ...(linkedTo ? { expectedIngredientId: linkedTo.id } : {}) } satisfies OperatorProductMatchRequest,
      }),
    onSuccess: (_res, food) => {
      onDone(food ? `Prodotto «${item.name}» abbinato a «${food.name}».` : `Prodotto «${item.name}» lasciato senza alimento.`);
      void qc.invalidateQueries({ queryKey: queryKeys.operatorCatalog });
    },
  });

  return (
    <li className={styles.item}>
      <div>
        <p className={styles.itemTitle}>{item.name}</p>
        <p className={styles.itemMeta}>
          {item.brand ? `${item.brand} · ` : null}
          {item.packageLabel} · in <span className="num">{item.stores}</span> {item.stores === 1 ? "negozio" : "negozi"}
        </p>
      </div>
      {children}
      {open ? (
        <form
          className={styles.inlineForm}
          onSubmit={(e) => {
            e.preventDefault();
            if (target && !settle.isPending) settle.mutate(target);
          }}
        >
          <div className={styles.narrowField}>
            <IngredientPicker label={`Alimento per «${item.name}»`} value={target} onChange={setTarget} exclude={linkedTo} required />
          </div>
          <div className="fill-rows">
            <Button type="submit" disabled={!target || settle.isPending}>
              {settle.isPending ? "Salvo…" : "Abbina"}
            </Button>
            <Button
              variant="secondary"
              disabled={settle.isPending}
              onClick={() => {
                setOpen(false);
                settle.reset();
              }}
            >
              Annulla
            </Button>
          </div>
        </form>
      ) : (
        <div className="fill-rows">
          {proposed.map((c) => (
            <Button key={c.id} variant="secondary" disabled={settle.isPending} onClick={() => settle.mutate({ id: c.id, name: c.name })}>
              Usa {c.name}
            </Button>
          ))}
          <Button variant="secondary" disabled={settle.isPending} onClick={() => setOpen(true)}>
            Scegli un altro alimento
          </Button>
          <Button variant="secondary" disabled={settle.isPending} onClick={() => settle.mutate(null)}>
            {linkedTo || proposed.length > 0 ? "Nessuno di questi" : "Nessun alimento"}
          </Button>
        </div>
      )}
      <RowError error={settle.error} onReload={settle.reset} />
    </li>
  );
}

/** A product in doubt, with why each food is only proposed. */
export function ProductReviewRow({ item, onDone }: { item: ProductReviewItem; onDone: (text: string) => void }) {
  return (
    <ProductRow item={item} proposed={item.candidates} onDone={onDone}>
      {item.candidates.length > 0 ? (
        <ul className={styles.examples} aria-label={`Alimenti possibili per ${item.name}`}>
          {item.candidates.map((c) => (
            <li key={c.id} className={styles.example}>
              «{c.name}»: {PRODUCT_DOUBT_LABELS[c.why]}
            </li>
          ))}
        </ul>
      ) : null}
    </ProductRow>
  );
}

/**
 * The products linked from their name, to find a wrong one and correct it (docs/algoritmi/prodotti.md
 * §4). Closed, and not asked for until it opens: with an empty queue there is nothing to do here.
 */
export function ProductLinksSection() {
  const [open, setOpen] = useState(false);
  return (
    <Disclosure
      look="box"
      className={styles.productLinks}
      title="Abbinati dal nome"
      hint="I prodotti collegati da soli a un alimento: se uno è sbagliato, si corregge qui."
      open={open}
      onOpenChange={setOpen}
    >
      {open ? <ProductLinks /> : null}
    </Disclosure>
  );
}

function ProductLinks() {
  const [text, setText] = useState("");
  const [limit, setLimit] = useState(OPERATOR_QUEUE_PAGE);
  const [outcome, setOutcome] = useState<RowOutcome | null>(null);
  const searchId = useId();
  const search = useRef<HTMLInputElement>(null);
  const q = useDebounced(text.trim(), 250);
  const links = useQuery({ ...operatorProductLinksQuery({ q, limit }), placeholderData: keepPreviousData });

  return (
    <>
      <div className={`${f.field} ${styles.narrowField}`}>
        <label htmlFor={searchId} className={f.label}>
          Cerca un prodotto, una marca o un alimento
        </label>
        <input
          ref={search}
          id={searchId}
          className={f.input}
          type="search"
          value={text}
          maxLength={80}
          onChange={(e) => {
            setText(e.target.value);
            setLimit(OPERATOR_QUEUE_PAGE);
            setOutcome(null);
          }}
        />
      </div>
      {links.isPending ? (
        <Loading label="Carico i prodotti abbinati…" />
      ) : links.isError ? (
        <ErrorState error={links.error} onRetry={() => void links.refetch()} />
      ) : (
        <div>
          <OutcomeRows<ProductLinkItem>
            items={links.data.items}
            outcome={outcome}
            onClose={(near) => {
              (near ?? search.current)?.focus();
              setOutcome(null);
            }}
            empty={q ? `Nessun prodotto abbinato dal nome con «${q}».` : "Nessun prodotto abbinato dal nome."}
          >
            {(item, index) => (
              <ProductRow key={item.productId} item={item} linkedTo={item.ingredient} onDone={(done) => setOutcome((o) => ({ id: (o?.id ?? 0) + 1, index, text: done }))}>
                <p className={styles.example}>Abbinato a «{item.ingredient.name}».</p>
              </ProductRow>
            )}
          </OutcomeRows>
          <More
            shown={links.data.items.length}
            total={links.data.total}
            what="prodotti abbinati"
            loading={links.isPlaceholderData}
            onMore={() => setLimit((n) => n + OPERATOR_QUEUE_PAGE)}
          />
        </div>
      )}
    </>
  );
}
