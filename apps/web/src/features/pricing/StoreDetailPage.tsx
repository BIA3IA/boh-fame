import { type Availability, type IngredientRef, type ManualPriceCreate, type ManualPriceResult, OSM_ATTRIBUTION, type ProductWithPrice, type Unit } from "@boh/contracts";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useId, useRef, useState } from "react";
import { useParams } from "react-router";
import { IngredientPicker } from "../../components/ingredients/IngredientPicker.tsx";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { DateField } from "../../components/ui/DateField.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { Badge, PageHeader, Reading } from "../../components/ui/Page.tsx";
import { Empty, ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError, newIdempotencyKey } from "../../lib/api.ts";
import { useDebounced } from "../../lib/hooks.ts";
import { usePreference } from "../../lib/preferences.ts";
import { ensureGuestSession, productsQuery, queryKeys, salesContextQuery } from "../../lib/queries.ts";
import { keepUnits } from "../../lib/text.ts";
import { GATES, SignInPanel } from "../account/AccountGate.tsx";
import { useAccess } from "../account/account.ts";
import f from "../forms.module.css";
import { euro, observedLabel, parseAmount, parseEuroToCents, todayInRome, UNIT_OPTIONS } from "./format.ts";
import { contextDetails, contextName, coverageLabel, NEARBY_PRICES_NOTE } from "./labels.ts";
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

function usePriceMutation(contextId: string, onDone: () => void) {
  const qc = useQueryClient();
  const key = useRef(newIdempotencyKey());
  return useMutation({
    mutationFn: async (body: ManualPriceCreate) => {
      await ensureGuestSession();
      return api<ManualPriceResult>("/price-observations/manual", { method: "POST", body, idempotencyKey: key.current });
    },
    onSuccess: () => {
      key.current = newIdempotencyKey();
      void qc.invalidateQueries({ queryKey: queryKeys.productsAll });
      void qc.invalidateQueries({ queryKey: queryKeys.salesContextsAll });
      void qc.invalidateQueries({ queryKey: queryKeys.salesContext(contextId) });
      void qc.invalidateQueries({ queryKey: queryKeys.quotes });
      onDone();
    },
  });
}

function NewProductForm({ contextId, inUse }: { contextId: string; inUse: boolean }) {
  const [open, setOpen] = useState(false);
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
    <form className={styles.priceForm} onSubmit={submit} noValidate aria-labelledby="new-price-title">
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

function UpdatePriceForm({ contextId, product, onClose }: { contextId: string; product: ProductWithPrice; onClose: () => void }) {
  const [price, setPrice] = useState(product.observation ? (product.observation.price.amountCents / 100).toFixed(2).replace(".", ",") : "");
  const [date, setDate] = useState(todayInRome());
  const [availability, setAvailability] = useState<Availability>("available");
  const [tried, setTried] = useState(false);
  const save = usePriceMutation(contextId, onClose);
  const cents = parseEuroToCents(price);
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

function ProductRow({ contextId, product, canPrice }: { contextId: string; product: ProductWithPrice; canPrice: boolean }) {
  const [editing, setEditing] = useState(false);
  const o = product.observation;
  const promo = o?.promotion;
  const promoActive = promo && (!promo.validUntil || new Date(promo.validUntil) > new Date());
  return (
    <li className={styles.product}>
      <div className={styles.productMain}>
        <div className={styles.productText}>
          <p className={styles.productName}>
            {product.name}
            {product.brand ? <span className={styles.brand}> · {product.brand}</span> : null}
          </p>
          <p className={f.hint}>
            {keepUnits(product.packageLabel)}
            {o ? ` · visto il ${observedLabel(o.observedAt, o.observedAtPrecision)}` : ""}
            <PriceCredit attribution={o?.attribution} />
          </p>
          <div className={styles.badges}>
            {o?.sourceType === "demo" ? <Badge tone="demo">Demo</Badge> : null}
            {o?.sourceType === "manual" ? <Badge>Inserito da te</Badge> : null}
            {product.variableWeight ? <Badge>Peso variabile</Badge> : null}
            {o?.availability === "unavailable" ? <Badge tone="warning">Esaurito</Badge> : null}
            {promo && promoActive ? (
              <Badge tone="success">
                {promo.description ?? "In offerta"}
                {promo.requiresLoyaltyCard ? " · con carta" : ""}
              </Badge>
            ) : null}
          </div>
        </div>
        <div className={styles.productPrice}>
          {o ? <span className={styles.price}>{euro(o.price.amountCents)}</span> : <span className={f.hint}>Nessun prezzo</span>}
          {canPrice ? (
            <Button variant="secondary" aria-expanded={editing} onClick={() => setEditing((v) => !v)} aria-label={`Aggiorna il prezzo di ${product.name}`}>
              Aggiorna
            </Button>
          ) : null}
        </div>
      </div>
      {editing ? <UpdatePriceForm contextId={contextId} product={product} onClose={() => setEditing(false)} /> : null}
    </li>
  );
}

export function StoreDetailPage() {
  const { contextId = "" } = useParams();
  const ctx = useQuery(salesContextQuery(contextId));
  const [text, setText] = useState("");
  const q = useDebounced(text.trim(), 250);
  const searchId = useId();
  const products = useQuery({ ...productsQuery(contextId, q), enabled: ctx.isSuccess, placeholderData: keepPreviousData });
  const [currentId, setCurrentId] = usePreference("salesContextId");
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
  return (
    <>
      <PageHeader title={contextName(c)} lead={contextDetails(c)}>
        <div className={styles.badges}>
          {currentId === c.id ? <Badge tone="success">In uso per le stime</Badge> : null}
          {c.dataMode === "demo" ? <Badge tone="demo">Demo: prezzi inventati</Badge> : null}
          {c.osmId ? <Badge>Scelto vicino a te</Badge> : c.scope === "private" ? <Badge>Aggiunto da te</Badge> : null}
          <Badge tone={c.coverage?.pricedProducts ? "success" : "muted"}>{coverageLabel(c)}</Badge>
          {c.coverage?.lastObservedAt ? <Badge>Ultimo prezzo: {observedLabel(c.coverage.lastObservedAt, "date")}</Badge> : null}
        </div>
        {c.osmId ? (
          <p className={`${f.hint} ${styles.osmNote}`}>
            {NEARBY_PRICES_NOTE} Nome e indirizzo da{" "}
            <a href={OSM_ATTRIBUTION.url} target="_blank" rel="noreferrer">
              {OSM_ATTRIBUTION.text}
            </a>
            .
          </p>
        ) : null}
        <div className={f.actions} style={{ marginTop: "var(--space-3)" }}>
          {currentId === c.id ? null : <Button onClick={() => setCurrentId(c.id)}>Usa questo negozio</Button>}
          <ButtonLink variant="secondary" to="/negozi">
            Altri negozi
          </ButtonLink>
        </div>
      </PageHeader>

      {/* Manual prices need an account; reading the store's prices does not. */}
      {access === "account" ? (
        <NewProductForm contextId={c.id} inUse={currentId === c.id} />
      ) : access === "visitor" ? (
        <SignInPanel title="Inserire prezzi è per chi ha un account" compact>
          Con un account aggiungi i prezzi che leggi sullo scaffale o sullo scontrino: restano tuoi e servono alle tue stime.
        </SignInPanel>
      ) : null}

      <section aria-labelledby="products-title" className={styles.productsSection}>
        <h2 id="products-title" className={styles.sectionTitle}>
          Prodotti e prezzi
        </h2>
        <div className={`${f.field} ${styles.productSearch}`}>
          <label htmlFor={searchId} className={f.label}>
            Cerca un prodotto
          </label>
          <input id={searchId} className={f.input} type="search" value={text} maxLength={80} placeholder="es. pasta, uova, basilico" onChange={(e) => setText(e.target.value)} />
        </div>
        {products.isPending ? (
          <Loading />
        ) : products.isError ? (
          <ErrorState error={products.error} onRetry={() => void products.refetch()} />
        ) : products.data.items.length === 0 ? (
          <Empty title={q ? "Nessun prodotto trovato" : "Ancora nessun prezzo qui"} art={q ? "search" : "store"}>
            {access !== "account"
              ? q
                ? "Prova con un altro nome."
                : "Nessuno ha ancora inserito prezzi qui."
              : q
                ? "Prova con un altro nome, oppure inserisci il prodotto con il suo prezzo."
                : "Inserisci il primo prezzo che hai visto in questo negozio."}
          </Empty>
        ) : (
          <ul className={styles.products} aria-busy={products.isFetching}>
            {products.data.items.map((p) => (
              <ProductRow key={p.id} contextId={c.id} product={p} canPrice={access === "account"} />
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
