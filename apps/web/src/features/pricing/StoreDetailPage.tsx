import {
  type Availability,
  DEPARTMENT_LABELS,
  type Department,
  type IngredientRef,
  type ManualPriceCreate,
  type ManualPriceResult,
  OSM_ATTRIBUTION,
  type PriceAttribution,
  type ProductWithPrice,
  STORE_PRODUCTS_PAGE,
  type Unit,
} from "@boh/contracts";
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil } from "lucide-react";
import { type FormEvent, Fragment, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useLocation, useParams } from "react-router";
import { IngredientPicker } from "../../components/ingredients/IngredientPicker.tsx";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { DateField } from "../../components/ui/DateField.tsx";
import { Disclosure } from "../../components/ui/Disclosure.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { More, useFirstNewRow } from "../../components/ui/More.tsx";
import { Pieces } from "../../components/ui/Pieces.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { Badge, PageHeader, Reading } from "../../components/ui/Page.tsx";
import { Empty, ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError, newIdempotencyKey } from "../../lib/api.ts";
import { useDebounced } from "../../lib/hooks.ts";
import { ensureGuestSession, queryKeys, salesContextQuery, storeDepartmentsQuery, type StoreFilter, storeProductsQuery } from "../../lib/queries.ts";
import { keepUnits } from "../../lib/text.ts";
import { GATES, SignInPanel } from "../account/AccountGate.tsx";
import { useAccess } from "../account/account.ts";
import { useStoreChoice } from "../decide/resolved.ts";
import f from "../forms.module.css";
import { euro, observedLabel, parseAmount, parseEuroToCents, todayInRome, UNIT_OPTIONS } from "./format.ts";
import { contextDetails, contextName, coverageLabel, NEARBY_PRICES_NOTE, ONLY_STORE_HINT } from "./labels.ts";
import { LoyaltyCheck } from "./LoyaltyCheck.tsx";
import styles from "./pricing.module.css";
import { PriceCredit } from "./PriceCredit.tsx";

const AVAILABILITY: Array<{ value: Availability; label: string }> = [
  { value: "available", label: "C'era" },
  { value: "unavailable", label: "Esaurito" },
  { value: "unknown", label: "Non so" },
];

/** Price, date and availability: shared by "new product" and "update price". */
function PriceFields({
  price,
  setPrice,
  date,
  setDate,
  availability,
  setAvailability,
  tried,
}: {
  price: string;
  setPrice: (v: string) => void;
  date: string;
  setDate: (v: string) => void;
  availability: Availability;
  setAvailability: (v: Availability) => void;
  tried: boolean;
}) {
  const priceId = useId();
  const name = useId();
  const cents = parseEuroToCents(price);
  const today = todayInRome();
  const future = date > today;
  return (
    <>
      <div className={styles.twoCols}>
        <div className={f.field}>
          <label htmlFor={priceId} className={f.label}>
            Prezzo della confezione (€)
          </label>
          <input
            id={priceId}
            className={f.input}
            inputMode="decimal"
            value={price}
            placeholder="es. 1,29"
            aria-invalid={tried && cents === null}
            onChange={(e) => setPrice(e.target.value)}
          />
          {tried && cents === null ? <p className={f.error}>Scrivi il prezzo in euro, ad esempio 1,29.</p> : null}
        </div>
        <DateField label="Visto il" value={date} max={today} invalid={future} onChange={setDate}>
          {future ? <p className={f.error}>La data non può essere nel futuro.</p> : null}
        </DateField>
      </div>
      <fieldset className={styles.inlineRadios}>
        <legend className={f.label}>Disponibilità</legend>
        {AVAILABILITY.map((a) => (
          <label key={a.value} className={styles.pill}>
            <input type="radio" name={name} checked={availability === a.value} onChange={() => setAvailability(a.value)} />
            <span>{a.label}</span>
          </label>
        ))}
      </fieldset>
    </>
  );
}

function usePriceMutation(contextId: string, onDone: (saved: ManualPriceResult) => void) {
  const qc = useQueryClient();
  const key = useRef(newIdempotencyKey());
  return useMutation({
    mutationFn: async (body: ManualPriceCreate) => {
      await ensureGuestSession();
      return api<ManualPriceResult>("/price-observations/manual", { method: "POST", body, idempotencyKey: key.current });
    },
    onSuccess: (result) => {
      key.current = newIdempotencyKey();
      void qc.invalidateQueries({ queryKey: queryKeys.productsAll });
      void qc.invalidateQueries({ queryKey: queryKeys.salesContextsAll });
      void qc.invalidateQueries({ queryKey: queryKeys.salesContext(contextId) });
      void qc.invalidateQueries({ queryKey: queryKeys.quotes });
      onDone(result);
    },
  });
}

function NewProductForm({ contextId, inUse }: { contextId: string; inUse: boolean }) {
  // «Inserisci un prezzo» on «Boh, negozio e prezzi» comes straight to the form.
  const asked = useLocation().hash === "#prezzo";
  const [open, setOpen] = useState(asked);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (!asked) return;
    form.current?.querySelector<HTMLElement>("input")?.focus({ preventScroll: true });
    // Only as far as the form needs: the name of the store stays in sight where there is room.
    form.current?.scrollIntoView?.({ block: "nearest" });
  }, [asked]);
  const [ingredient, setIngredient] = useState<IngredientRef | null>(null);
  const [name, setName] = useState("");
  const [brand, setBrand] = useState("");
  const [amount, setAmount] = useState("");
  const [unit, setUnit] = useState<Unit>("g");
  const [variableWeight, setVariableWeight] = useState(false);
  const [price, setPrice] = useState("");
  const [date, setDate] = useState(todayInRome());
  const [availability, setAvailability] = useState<Availability>("available");
  const [tried, setTried] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [pickerKey, setPickerKey] = useState(0);
  const ids = { name: useId(), brand: useId(), amount: useId() };
  const qty = parseAmount(amount);
  const cents = parseEuroToCents(price);

  const save = usePriceMutation(contextId, () => {
    setSaved(name.trim());
    setIngredient(null);
    setName("");
    setBrand("");
    setAmount("");
    setPrice("");
    setVariableWeight(false);
    setTried(false);
    setPickerKey((k) => k + 1);
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    setSaved(null);
    if (!ingredient || !name.trim() || !qty || cents === null || date > todayInRome()) return;
    save.mutate({
      contextId,
      newProduct: { ingredientId: ingredient.id, name: name.trim(), brand: brand.trim() || null, packageQuantity: { value: qty, unit }, variableWeight },
      priceCents: cents,
      observedOn: date,
      availability,
    });
  };

  if (!open) {
    return (
      <div className={styles.addProductCta}>
        <div>
          <p className={styles.ctaTitle}>Hai visto un prezzo?</p>
          <p className={f.hint}>Inseriscilo: vale solo per questo negozio e lo vedi solo tu.</p>
        </div>
        {/* One filled button per view (docs/design.md, rule 7): while «Usa questo negozio» is
            offered, that one; once the store is in use, this one. */}
        <Button variant={inUse ? "primary" : "secondary"} onClick={() => setOpen(true)}>
          Inserisci un prezzo
        </Button>
        {saved ? (
          <p role="status" className={styles.saved}>
            Prezzo di «{saved}» salvato.
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <form ref={form} id="prezzo" className={styles.priceForm} onSubmit={submit} noValidate aria-labelledby="new-price-title">
      <h2 id="new-price-title" className={styles.sectionTitle}>
        Nuovo prodotto e prezzo
      </h2>
      <IngredientPicker key={pickerKey} label="Che ingrediente è?" value={ingredient} onChange={setIngredient} required />
      {tried && !ingredient ? <p className={f.error}>Scegli l'ingrediente dall'elenco: serve per usarlo nelle ricette.</p> : null}
      <div className={styles.twoCols}>
        <div className={f.field}>
          <label htmlFor={ids.name} className={f.label}>
            Nome sulla confezione
          </label>
          <input id={ids.name} className={f.input} value={name} maxLength={200} placeholder="es. Spaghetti n.5" aria-invalid={tried && !name.trim()} onChange={(e) => setName(e.target.value)} />
          {tried && !name.trim() ? <p className={f.error}>Scrivi il nome del prodotto.</p> : null}
        </div>
        <div className={f.field}>
          <label htmlFor={ids.brand} className={f.label}>
            Marca <span className={styles.optional}>(facoltativa)</span>
          </label>
          <input id={ids.brand} className={f.input} value={brand} maxLength={80} onChange={(e) => setBrand(e.target.value)} />
        </div>
      </div>
      <div className={styles.qtyRow}>
        <div className={f.field}>
          <label htmlFor={ids.amount} className={f.label}>
            Contenuto della confezione
          </label>
          <input id={ids.amount} className={f.input} inputMode="decimal" value={amount} placeholder="es. 500" aria-invalid={tried && !qty} onChange={(e) => setAmount(e.target.value)} />
        </div>
        <Select label="Unità" value={unit} onChange={(v) => setUnit(v as Unit)} options={UNIT_OPTIONS} />
      </div>
      {tried && !qty ? <p className={f.error}>Indica quanto contiene la confezione, ad esempio 500 g.</p> : null}
      <label className={styles.check}>
        <input type="checkbox" checked={variableWeight} onChange={(e) => setVariableWeight(e.target.checked)} />
        <span>Peso variabile (frutta, verdura, banco): il costo sarà indicativo</span>
      </label>
      <PriceFields price={price} setPrice={setPrice} date={date} setDate={setDate} availability={availability} setAvailability={setAvailability} tried={tried} />
      <div className={f.actions}>
        <Button type="submit" disabled={save.isPending}>
          {save.isPending ? "Salvo…" : "Salva prezzo"}
        </Button>
        <Button variant="secondary" onClick={() => setOpen(false)}>
          Chiudi
        </Button>
      </div>
      {saved ? (
        <p role="status" className={styles.saved}>
          Prezzo di «{saved}» salvato. Puoi inserirne un altro.
        </p>
      ) : null}
      {save.isError ? <ErrorState error={save.error} /> : null}
    </form>
  );
}

function UpdatePriceForm({ contextId, product, onClose, onSaved }: { contextId: string; product: ProductWithPrice; onClose: () => void; onSaved: (shown: boolean) => void }) {
  const [price, setPrice] = useState(product.observation ? (product.observation.price.amountCents / 100).toFixed(2).replace(".", ",") : "");
  const [date, setDate] = useState(todayInRome());
  const [availability, setAvailability] = useState<Availability>("available");
  const [tried, setTried] = useState(false);
  const cents = parseEuroToCents(price);
  const save = usePriceMutation(contextId, (result) => {
    // Dated in the past, it can stay behind a later one.
    const o = result.product.observation;
    onSaved(o?.sourceType === "manual" && o.price.amountCents === cents);
    onClose();
  });
  return (
    <form
      className={styles.inlineForm}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        if (cents === null || date > todayInRome()) return;
        save.mutate({ contextId, productId: product.id, priceCents: cents, observedOn: date, availability });
      }}
    >
      <PriceFields price={price} setPrice={setPrice} date={date} setDate={setDate} availability={availability} setAvailability={setAvailability} tried={tried} />
      <div className={f.actions}>
        <Button type="submit" disabled={save.isPending}>
          Salva prezzo
        </Button>
        <Button variant="secondary" onClick={onClose}>
          Annulla
        </Button>
      </div>
      {save.isError ? <ErrorState error={save.error} /> : null}
    </form>
  );
}

/** The day a price was seen, as the badge on top and the rows write it. */
const seenOn = (iso: string) => observedLabel(iso, "date");

interface ProductRowProps {
  contextId: string;
  product: ProductWithPrice;
  canPrice: boolean;
  /** The store's latest price: a row says its date only when it's another day. */
  latest: string | null;
  editing: boolean;
  /** Alone on its line, across both columns. */
  wide: boolean;
  onEdit: (open: boolean) => void;
}

function ProductRow({ contextId, product, canPrice, latest, editing, wide, onEdit }: ProductRowProps) {
  const row = useRef<HTMLLIElement>(null);
  const pencil = useRef<HTMLButtonElement>(null);
  const toggled = useRef(false);
  const [saved, setSaved] = useState<string | null>(null);
  const change = (open: boolean) => {
    toggled.current = true;
    if (open) setSaved(null);
    onEdit(open);
  };
  // Into the form when it opens, back to the pencil when it closes (docs/design.md, «La dispensa»).
  useEffect(() => {
    if (!toggled.current) return;
    if (editing) row.current?.querySelector<HTMLElement>("form input")?.focus();
    else pencil.current?.focus();
  }, [editing]);
  const o = product.observation;
  const promo = o?.promotion;
  const promoActive = promo && (!promo.validUntil || new Date(promo.validUntil) > new Date());
  const facts: ReactNode[] = [
    keepUnits(product.packageLabel),
    o && !(latest && seenOn(latest) === seenOn(o.observedAt)) ? `visto il ${observedLabel(o.observedAt, o.observedAtPrecision)}` : null,
    o?.sourceType === "demo" ? "demo" : null,
    o?.sourceType === "manual" ? "Inserito da te" : null,
    product.variableWeight ? "peso variabile" : null,
    o?.availability === "unavailable" ? <strong className={styles.soldOut}>Esaurito</strong> : null,
    promo && promoActive ? (
      <strong className={styles.offer}>
        {promo.description ?? "In offerta"}
        {promo.requiresLoyaltyCard ? ", con carta" : ""}
      </strong>
    ) : null,
  ].filter(Boolean);
  return (
    <li ref={row} className={styles.product} data-wide={wide || undefined} tabIndex={-1}>
      <div className={styles.productMain}>
        <div className={styles.productText}>
          <p className={styles.productName}>
            {product.name}
            {product.brand ? <span className={styles.brand}> · {product.brand}</span> : null}
          </p>
          <Pieces className={styles.productFacts} parts={facts} />
        </div>
        {o ? <span className={styles.price}>{euro(o.price.amountCents)}</span> : <span className={f.hint}>Nessun prezzo</span>}
        {canPrice ? (
          <Button
            ref={pencil}
            variant="secondary"
            className={styles.pencil}
            aria-expanded={editing}
            onClick={() => change(!editing)}
            aria-label={`Aggiorna il prezzo di ${product.name}`}
            title="Aggiorna il prezzo"
          >
            <Icon as={Pencil} size={18} />
          </Button>
        ) : null}
      </div>
      {editing ? <UpdatePriceForm contextId={contextId} product={product} onClose={() => change(false)} onSaved={(shown) => setSaved(shown ? "Prezzo salvato." : "Prezzo salvato. Qui resta quello più recente.")} /> : null}
      {/* There from when the form opens, or a screen reader would not say it. */}
      {editing || saved ? (
        <p role="status" className={saved ? styles.saved : "visually-hidden"}>
          {saved}
        </p>
      ) : null}
    </li>
  );
}

/** Whose prices these are, once under the list instead of on every row. */
function Credits({ items }: { items: ProductWithPrice[] }) {
  const sources = new Map<string, PriceAttribution>();
  for (const { observation } of items) {
    const a = observation?.attribution;
    if (a) sources.set([a.label, a.url, a.licence].join("|"), a);
  }
  if (sources.size === 0) return null;
  return (
    <p className={f.hint}>
      Prezzi da{" "}
      {[...sources].map(([key, a], i) => (
        <Fragment key={key}>
          <PriceCredit attribution={a} prefix={i ? "; " : ""} />
        </Fragment>
      ))}
      .
    </p>
  );
}

/**
 * On two columns an open form would leave a hole beside it: its row takes the whole line, and so does
 * the one before when it would be left alone on the left. The order never changes.
 */
function wideRows(ids: string[], editing: ReadonlySet<string>): Set<string> {
  const wide = new Set<string>();
  let right = false;
  ids.forEach((id, i) => {
    if (!editing.has(id)) {
      right = !right;
      return;
    }
    if (right) wide.add(ids[i - 1]!);
    wide.add(id);
    right = false;
  });
  return wide;
}

const productsFound = (n: number) => (n === 0 ? "Nessun cibo trovato" : n === 1 ? "1 cibo trovato" : `${n} cibi trovati`);

/** A page of foods and «Mostra altri»: a department, what a search finds, or a small store whole. */
function ProductList({ contextId, filter, canPrice, name }: { contextId: string; filter: StoreFilter; canPrice: boolean; name: string }) {
  const [editing, setEditing] = useState<ReadonlySet<string>>(new Set());
  const latest = useQuery(salesContextQuery(contextId)).data?.coverage?.lastObservedAt ?? null;
  const searching = filter.q !== undefined;
  const products = useInfiniteQuery({ ...storeProductsQuery(contextId, filter), placeholderData: searching ? keepPreviousData : undefined });
  const items = products.data?.pages.flatMap((p) => p.items) ?? [];
  const total = products.data?.pages.at(-1)?.total ?? 0;
  const rows = useFirstNewRow<HTMLUListElement>(items.length, filter.q ?? "");
  const wide = wideRows(items.map((p) => p.id), editing);
  const edit = (id: string, open: boolean) =>
    setEditing((now) => {
      const next = new Set(now);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });
  const settled = products.isSuccess && !products.isPlaceholderData;
  const more = () => {
    rows.mark();
    void products.fetchNextPage();
  };
  return (
    <div className={styles.productList}>
      {/* There before its words, or a screen reader would not say them. */}
      {searching ? (
        <p className={total > 0 ? f.hint : "visually-hidden"} role="status">
          {settled ? productsFound(total) : ""}
        </p>
      ) : null}
      <p className="visually-hidden" role="status">
        {!settled ? "" : total > items.length ? `Ne vedi ${items.length} su ${total}` : products.data.pages.length > 1 ? `Li vedi tutti: ${items.length}` : ""}
      </p>
      {products.isPending ? (
        <Loading />
      ) : products.isError && !products.data ? (
        <ErrorState error={products.error} onRetry={() => void products.refetch()} />
      ) : items.length === 0 ? (
        searching ? (
          <Empty title="Nessun cibo trovato" art="search">
            Prova con un altro nome.
          </Empty>
        ) : null
      ) : (
        <>
          <ul ref={rows.ref} className={styles.products} aria-label={name} aria-busy={products.isFetching}>
            {items.map((p) => (
              <ProductRow
                key={p.id}
                contextId={contextId}
                product={p}
                canPrice={canPrice}
                latest={latest}
                editing={editing.has(p.id)}
                wide={wide.has(p.id)}
                onEdit={(open) => edit(p.id, open)}
              />
            ))}
          </ul>
          {products.isFetchNextPageError ? (
            <ErrorState error={products.error} onRetry={more} />
          ) : products.hasNextPage ? (
            <More shown={items.length} total={total} what="cibi" loading={products.isFetchingNextPage} onMore={more} />
          ) : null}
          <Credits items={items} />
        </>
      )}
    </div>
  );
}

function DepartmentRow({ contextId, department, count, canPrice }: { contextId: string; department: Department; count: number; canPrice: boolean }) {
  const [open, setOpen] = useState(false);
  const [read, setRead] = useState(false);
  const label = DEPARTMENT_LABELS[department];
  return (
    <Disclosure
      open={open}
      onOpenChange={(now) => {
        setOpen(now);
        if (now) setRead(true);
      }}
      title={
        <>
          {label} <span className={`num ${styles.departmentCount}`}>{count}</span>
        </>
      }
    >
      {/* Its foods are read when it first opens, and stay: closing it must not lose a price half written. */}
      {read ? <ProductList contextId={contextId} filter={{ department }} canPrice={canPrice} name={label} /> : null}
    </Disclosure>
  );
}

/**
 * The foods of the store (docs/decisions.md, «La pagina di un negozio»): the search and the closed
 * departments, or straight the foods when they all fit in one page.
 */
function StoreFoods({ contextId, canPrice }: { contextId: string; canPrice: boolean }) {
  const departments = useQuery(storeDepartmentsQuery(contextId));
  const [text, setText] = useState("");
  const typed = text.trim();
  const q = useDebounced(typed, 250);
  const searching = typed !== "" && q !== "";
  const searchId = useId();
  if (departments.isPending) return <Loading />;
  if (departments.isError && !departments.data) return <ErrorState error={departments.error} onRetry={() => void departments.refetch()} />;
  const { departments: rows, total } = departments.data;
  if (total === 0) return <p className={styles.noFoods}>Ancora nessun cibo con un prezzo in questo negozio.</p>;
  if (total <= STORE_PRODUCTS_PAGE) return <ProductList contextId={contextId} filter={{}} canPrice={canPrice} name="Cibi e prezzi" />;
  return (
    <>
      <div className={`${f.field} ${styles.productSearch}`} role="search" aria-label="Cerca in questo negozio">
        <label htmlFor={searchId} className={f.label}>
          Cerca un cibo
        </label>
        <input id={searchId} className={f.input} type="search" value={text} maxLength={80} placeholder="es. pasta, uova, basilico" onChange={(e) => setText(e.target.value)} />
      </div>
      {searching ? <ProductList contextId={contextId} filter={{ q }} canPrice={canPrice} name="Cibi trovati" /> : null}
      {/* Hidden and not removed: what is open or half written is still there after the search. */}
      <div hidden={searching}>
        {rows.map((d) => (
          <DepartmentRow key={d.department} contextId={contextId} department={d.department} count={d.count} canPrice={canPrice} />
        ))}
      </div>
    </>
  );
}

export function StoreDetailPage() {
  const { contextId = "" } = useParams();
  const ctx = useQuery(salesContextQuery(contextId));
  const { contextId: currentId, suggested, setContextId: setCurrentId } = useStoreChoice();
  const access = useAccess();

  if (ctx.isPending) return <Loading />;
  if (ctx.isError) {
    if (ctx.error instanceof ApiError && ctx.error.status === 404) {
      return (
        <Reading>
          <PageHeader title="Negozio non trovato" lead="Non esiste oppure non è visibile da questo browser." />
          <ButtonLink to="/negozi">Tutti i negozi</ButtonLink>
        </Reading>
      );
    }
    // A guest's own store from before accounts: it comes back with sign-in.
    if (ctx.error instanceof ApiError && ctx.error.code === "ACCOUNT_REQUIRED") {
      return (
        <Reading>
          <PageHeader title="Un tuo negozio" />
          <SignInPanel title={GATES.stores.title} art={GATES.stores.art}>{GATES.stores.text}</SignInPanel>
        </Reading>
      );
    }
    return <ErrorState error={ctx.error} onRetry={() => void ctx.refetch()} />;
  }
  const c = ctx.data;
  // A few foods, or none, do not fill the wide page: the column of «Boh, negozio e prezzi».
  const small = (c.coverage?.pricedProducts ?? 0) <= STORE_PRODUCTS_PAGE;
  return (
    <Reading wide={!small}>
      <PageHeader title={contextName(c)} lead={contextDetails(c) || undefined}>
        <div className={styles.badges}>
          {currentId === c.id ? <Badge tone="success">In uso per le stime</Badge> : null}
          {c.dataMode === "demo" ? <Badge tone="demo">Demo: prezzi inventati</Badge> : null}
          {c.osmId ? <Badge>Scelto vicino a te</Badge> : c.scope === "private" ? <Badge>Aggiunto da te</Badge> : null}
          <Badge tone={c.coverage?.pricedProducts ? "success" : "muted"}>{coverageLabel(c)}</Badge>
          {c.coverage?.lastObservedAt ? <Badge>Ultimo prezzo: {seenOn(c.coverage.lastObservedAt)}</Badge> : null}
        </div>
        {suggested && currentId === c.id ? <p className={`${f.hint} ${styles.headNote}`}>{ONLY_STORE_HINT}</p> : null}
        {c.osmId ? (
          <p className={`${f.hint} ${styles.headNote}`}>
            {NEARBY_PRICES_NOTE} Nome e indirizzo da{" "}
            <a href={OSM_ATTRIBUTION.url} target="_blank" rel="noreferrer">
              {OSM_ATTRIBUTION.text}
            </a>
            .
          </p>
        ) : null}
        <div className={`fill-rows ${styles.headActions}`}>
          {currentId === c.id ? null : <Button onClick={() => setCurrentId(c.id)}>Usa questo negozio</Button>}
          <ButtonLink variant="secondary" to="/negozi">
            Altri negozi
          </ButtonLink>
        </div>
        {/* A visitor's switch is one for every store: it stays with the cost of a recipe. */}
        {access === "account" ? <LoyaltyCheck store={c} /> : null}
      </PageHeader>

      <section aria-labelledby="products-title" className={styles.productsSection}>
        <h2 id="products-title" className="visually-hidden">
          Cibi e prezzi
        </h2>
        <StoreFoods key={c.id} contextId={c.id} canPrice={access === "account"} />
      </section>

      {/* Manual prices need an account; reading the store's prices does not. */}
      {access === "account" ? (
        <NewProductForm contextId={c.id} inUse={currentId === c.id} />
      ) : access === "visitor" ? (
        <SignInPanel title="Inserire prezzi è per chi ha un account" compact>
          Con un account aggiungi i prezzi che leggi sullo scaffale o sullo scontrino: restano tuoi e servono alle tue stime.
        </SignInPanel>
      ) : null}
    </Reading>
  );
}
