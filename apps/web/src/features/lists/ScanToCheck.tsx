import type { IngredientRef, ListManualItemCreate, ScanMatches, ScanMatchesRequest, ShoppingItem, ShoppingList } from "@boh/contracts";
import { useMutation } from "@tanstack/react-query";
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { api, newIdempotencyKey } from "../../lib/api.ts";
import { cap, DOT, keepUnits } from "../../lib/text.ts";
import { BarcodeButton } from "../barcode/BarcodeButton.tsx";
import type { ScannedCode } from "../barcode/code.ts";
import { ProductCard } from "../barcode/ProductCard.tsx";
import { type Scan, useBarcodeLookup } from "../barcode/useLookup.ts";
import f from "../forms.module.css";
import { CodeDigits } from "../pantry/BarcodeAdd.tsx";
import { qtyLabel } from "../pricing/format.ts";
import { PriceCredit } from "../pricing/PriceCredit.tsx";
import styles from "./lists.module.css";
import { needText } from "./text.ts";

/** A code that is not one row for sure: the rows it may be, to choose from. None: it is not in the list. */
type Asked = { scan: Scan; food: IngredientRef | null; /** Chosen on the card, so its warnings were read. */ picked: boolean };
type Found = { scan: Scan; rows: string[]; food: IngredientRef | null };
/** `ticked`: the row to give back with «Annulla». */
type Said = { text: ReactNode; ticked?: string };

/** The label says something to read before taking it (§4.1): nothing is ticked by itself. */
const hasWarning = ({ lookup }: Scan) => {
  const warning = lookup?.food.allergenWarning;
  return !!warning && (warning.incomplete || (warning.ingredientName !== null && warning.allergens.length > 0));
};

const namesOf = (rows: ShoppingItem[]) => rows.map((r) => `«${cap(r.name)}»`).join(", ");

/**
 * «Spunta con il codice» (docs/algoritmi/codice-a-barre.md §6): one row is ticked at once, with
 * «Annulla»; between several you choose; none, and it can be added as already taken.
 */
export function ScanToCheck({
  id,
  list,
  path,
  shared,
  onCheck,
  onAdded,
  flat = false,
}: {
  id: string;
  /** With the ticks not sent yet already on its rows. */
  list: ShoppingList;
  /** Of the list, in the API. */
  path: string;
  /** Others read it: the code is not sent with the tick, and your own words for it are not proposed as a name. */
  shared: boolean;
  onCheck: (item: ShoppingItem, checked: boolean, gtin?: string) => void;
  onAdded: (list: ShoppingList) => void;
  /** In a window, which is its frame already. */
  flat?: boolean;
}) {
  const [found, setFound] = useState<Found | null>(null);
  const [said, setSaid] = useState<Said | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLElement>(null);
  const [backs, setBacks] = useState(0);
  // Whatever had the focus is gone: back to the reader, or to what there is to choose.
  useEffect(() => {
    if (backs > 0) panelRef.current?.focus();
  }, [backs]);
  useEffect(() => {
    if (found) cardRef.current?.focus();
  }, [found]);
  // The answer comes later: what counts are the rows and the ticks of that moment.
  const now = useRef(list);
  const shown = useRef(found);
  useLayoutEffect(() => {
    now.current = list;
    shown.current = found;
  });
  const needed = list.items.filter((i) => i.state === "needed");
  // The one question whose answer still counts: not after another one, a tick by hand, or closing the panel.
  const asked = useRef<Asked | null>(null);
  useEffect(
    () => () => {
      asked.current = null;
    },
    [],
  );

  const tick = (item: ShoppingItem, scan: Scan) => {
    asked.current = null;
    onCheck(item, true, shared ? undefined : scan.code.gtin);
    setFound(null);
    setSaid({ text: <TickedText item={item} scan={scan} />, ticked: item.id });
    setBacks((n) => n + 1);
  };

  const matches = useMutation({
    networkMode: "always",
    mutationFn: ({ scan, food }: Asked) =>
      api<ScanMatches>(`${path}/scan-matches`, { method: "POST", body: { gtin: scan.code.gtin, ...(food ? { ingredientId: food.id } : {}) } satisfies ScanMatchesRequest }),
    onSuccess: (answer, question) => {
      if (asked.current !== question) return;
      const { scan, food, picked } = question;
      const ids = [...answer.toBuy, ...answer.taken];
      const toBuy = now.current.items.filter((i) => ids.includes(i.id) && i.state === "needed" && !i.checked);
      if (toBuy.length === 1 && (picked || !hasWarning(scan))) return tick(toBuy[0]!, scan);
      setSaid(null);
      setFound({ scan, rows: ids, food });
    },
    onError: (_, question) => {
      if (asked.current !== question) return;
      const { scan } = question;
      setFound(null);
      setSaid({ text: <>Non riusciamo a cercare il codice <CodeDigits code={scan.code} /> adesso: spunta la riga a mano, o riprova tra poco.</> });
      setBacks((n) => n + 1);
    },
  });
  const match = (question: Asked) => {
    asked.current = question;
    matches.mutate(question);
  };
  const lookup = useBarcodeLookup((scan) => {
    const proposal = scan.lookup?.food.proposal;
    match({ scan, food: proposal ? { id: proposal.ingredientId, name: proposal.name } : null, picked: false });
  }, list.context.salesContextId);

  const reset = (next: Said | null = null) => {
    lookup.forget();
    asked.current = null;
    setFound(null);
    setSaid(next);
  };
  const onCode = (code: ScannedCode) => {
    if (code.kind === "not_food") {
      reset({ text: <>Il codice <CodeDigits code={code} /> è di un libro, una rivista o un buono: non lo cerchiamo nella lista.</> });
      return;
    }
    reset();
    lookup.ask(code);
  };

  const searching = lookup.pending ?? (matches.isPending && asked.current ? asked.current.scan.code : null);
  const ticked = said?.ticked ? needed.find((i) => i.id === said.ticked && i.checked) : undefined;

  return (
    <div ref={panelRef} id={id} tabIndex={-1} role="group" aria-label="Spunta con il codice" className={flat ? `${styles.scan} ${styles.scanFlat}` : styles.scan}>
      <BarcodeButton onStart={() => reset()} onCode={onCode} />
      <div className={styles.scanSaid}>
        <p role="status">{searching ? <>Cerco il codice <CodeDigits code={searching} />…</> : said?.text}</p>
        {ticked && !searching ? (
          <Button
            variant="secondary"
            onClick={() => {
              onCheck(ticked, false);
              reset({ text: `Tolta la spunta a «${cap(ticked.name)}».` });
              setBacks((n) => n + 1);
            }}
          >
            Annulla
          </Button>
        ) : null}
      </div>
      {found ? (
        <ProductCard ref={cardRef} scan={found.scan} chosen={found.food} onPick={(food) => match({ scan: found.scan, food, picked: true })} inList>
          <Choice
            key={`${found.scan.code.gtin} ${found.food?.id ?? ""}`}
            found={found}
            needed={needed}
            path={path}
            shared={shared}
            onTick={(item) => tick(item, found.scan)}
            onAdded={(next, name) => {
              onAdded(next);
              // Another code is being looked for already: this answer must not stop it.
              if (shown.current !== found) return;
              reset({ text: `Aggiunto come già preso: «${cap(name)}».` });
              setBacks((n) => n + 1);
            }}
          />
        </ProductCard>
      ) : null}
    </div>
  );
}

/** What was ticked, and what was taken next to what was asked for. */
function TickedText({ item, scan }: { item: ShoppingItem; scan: Scan }) {
  const need = needText(item);
  const product = scan.lookup?.product;
  const size = product ? (product.packageLabel ?? (product.netQuantity ? qtyLabel(product.netQuantity) : null)) : null;
  return (
    <>
      Spuntato: <strong>{cap(item.name)}</strong>
      {need ? ` (${need})` : null}.
      {product ? (
        <>
          {" "}
          Hai preso {[product.name, product.brand, size ? keepUnits(size) : null].filter(Boolean).join(DOT)}
          <PriceCredit attribution={product.attribution} prefix=", dati di " />.
        </>
      ) : null}
    </>
  );
}

function Choice({
  found,
  needed,
  path,
  shared,
  onTick,
  onAdded,
}: {
  found: Found;
  needed: ShoppingItem[];
  path: string;
  shared: boolean;
  onTick: (item: ShoppingItem) => void;
  onAdded: (list: ShoppingList, name: string) => void;
}) {
  const rows = needed.filter((i) => found.rows.includes(i.id));
  const toBuy = rows.filter((i) => !i.checked);
  const others = needed.filter((i) => !i.checked);
  const [other, setOther] = useState("");
  const [name, setName] = useState(() => proposedName(found, shared));
  const nameId = useId();
  const key = useRef(newIdempotencyKey());
  const add = useMutation({
    networkMode: "always",
    mutationFn: (name: string) =>
      api<ShoppingList>(`${path}/items`, {
        method: "POST",
        idempotencyKey: key.current,
        body: { name, checked: true, ...(shared ? {} : { gtin: found.scan.code.gtin }) } satisfies ListManualItemCreate,
      }),
    onSuccess: (next, name) => onAdded(next, name),
  });

  if (toBuy.length > 0) {
    const question = toBuy.length === 1 ? "Spunto questa riga?" : "Quale riga spunto?";
    return (
      <div className={styles.scanFound} role="group" aria-label={question}>
        <p>
          <strong>{question}</strong>
        </p>
        <div className="fill-rows">
          {toBuy.map((i) => {
            const need = needText(i) ?? i.quantityText;
            return (
              <Button key={i.id} variant="secondary" onClick={() => onTick(i)}>
                {cap(i.name)}
                {need ? `${DOT}${need}` : null}
              </Button>
            );
          })}
        </div>
      </div>
    );
  }
  const picked = others.find((i) => i.id === other);
  return (
    <div className={styles.scanFound}>
      <p>
        <strong>{rows.length > 0 ? `Già nel carrello: ${namesOf(rows)}.` : "Non è in lista."}</strong>
      </p>
      {others.length > 0 ? (
        <div className={styles.scanPick}>
          <Select label="È una di queste righe?" value={other} onChange={setOther} options={[{ value: "", label: "Scegli la riga" }, ...others.map((i) => ({ value: i.id, label: cap(i.name) }))]} />
          <Button variant="secondary" disabled={!picked} onClick={() => picked && onTick(picked)}>
            Spunta la riga
          </Button>
        </div>
      ) : null}
      <form
        className={styles.scanPick}
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim() && !add.isPending) add.mutate(name.trim());
        }}
      >
        <div className={f.field}>
          <label htmlFor={nameId} className={f.label}>
            Lo aggiungo come già preso?
          </label>
          <input
            id={nameId}
            className={f.input}
            value={name}
            maxLength={300}
            placeholder="Che cos'è"
            onChange={(e) => {
              setName(e.target.value);
              // Another name is another row: a retry with the old key would be refused.
              key.current = newIdempotencyKey();
            }}
          />
        </div>
        <Button type="submit" variant="secondary" disabled={!name.trim() || add.isPending}>
          Aggiungi come preso
        </Button>
      </form>
      {add.isError ? (
        <p className={f.error} role="alert">
          {(add.error as Error).message}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The name it would have in the list. Where others read it, never the food or the words you gave the
 * code yourself, nor a food picked on the card, which may be your old choice; and Open Food Facts' words stay beside their credit, which a row does not carry.
 */
function proposedName({ scan: { lookup }, food }: Found, shared: boolean): string {
  const proposal = lookup?.food.proposal;
  const notYours = !!proposal && proposal.ingredientId === food?.id && proposal.reason !== "your_choice";
  if (food && (!shared || notYours)) return cap(food.name);
  const product = lookup?.product;
  if (!product || product.source === "open_food_facts" || (shared && product.source === "yours")) return "";
  return cap(product.name);
}
