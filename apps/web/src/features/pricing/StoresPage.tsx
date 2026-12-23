import type { ManualContextCreate, SalesContext } from "@boh/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, type RefObject, useEffect, useId, useRef, useState } from "react";
import { useLocation } from "react-router";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { OpenInPlace } from "../../components/ui/OpenInPlace.tsx";
import { Badge, PageHeader, Reading } from "../../components/ui/Page.tsx";
import { ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError, newIdempotencyKey } from "../../lib/api.ts";
import { ensureGuestSession, queryKeys, salesContextQuery } from "../../lib/queries.ts";
import { GATES, SignInPanel } from "../account/AccountGate.tsx";
import { useAccess } from "../account/account.ts";
import { useStoreChoice } from "../decide/resolved.ts";
import f from "../forms.module.css";
import { observedLabel } from "./format.ts";
import { contextDetails, contextName, coverageLabel, ONLY_STORE_HINT } from "./labels.ts";
import { StoreFinder } from "./StoreFinder.tsx";
import styles from "./pricing.module.css";

/** What the store in use is good for today, and so what to do next. */
function pricesNow(ctx: SalesContext, canPrice: boolean, othersPriced: boolean): string {
  const last = ctx.coverage?.lastObservedAt;
  if (ctx.coverage?.pricedProducts) return `${coverageLabel(ctx)}${last ? `, l'ultimo visto il ${observedLabel(last, "date")}` : ""}.`;
  const next = canPrice ? "Inserisci quelli che vedi quando fai la spesa, anche pochi alla volta" : "Con un account li inserisci tu";
  return `Qui non c'è ancora nessun prezzo, quindi non possiamo dirti quanto spendi. ${next}${othersPriced ? ", oppure cambia negozio: qualcuno li ha già" : ""}.`;
}

function CurrentStore({
  ctx,
  section,
  suggested,
  canPrice,
  othersPriced,
  changing,
  onChange,
}: {
  ctx: SalesContext;
  section: RefObject<HTMLElement | null>;
  suggested: boolean;
  canPrice: boolean;
  othersPriced: boolean;
  changing: boolean;
  onChange: () => void;
}) {
  const empty = !ctx.coverage?.pricedProducts;
  const place = contextDetails(ctx);
  return (
    <section ref={section} tabIndex={-1} className={styles.current} aria-labelledby="current-store">
      <div className={styles.currentText}>
        <h2 className={styles.currentLabel} id="current-store">
          Il tuo negozio
        </h2>
        <p className={styles.currentName}>
          {contextName(ctx)} {ctx.dataMode === "demo" ? <Badge tone="demo">Demo: prezzi inventati</Badge> : null}
        </p>
        {place ? <p className={f.hint}>{place}</p> : null}
        <p className={styles.currentPrices}>{pricesNow(ctx, canPrice, othersPriced)}</p>
        {suggested ? <p className={f.hint}>{ONLY_STORE_HINT}</p> : null}
      </div>
      <div className={`fill-rows ${styles.currentActions}`}>
        {empty && canPrice ? <ButtonLink to={`/negozi/${ctx.id}#prezzo`}>Inserisci un prezzo</ButtonLink> : <ButtonLink to={`/negozi/${ctx.id}`}>Vedi i prezzi</ButtonLink>}
        <Button variant="secondary" aria-expanded={changing} onClick={onChange}>
          Cambia negozio
        </Button>
      </div>
    </section>
  );
}

function AddStoreForm({ onCreated, onCancel }: { onCreated: (ctx: SalesContext) => void; onCancel: () => void }) {
  const qc = useQueryClient();
  const nameId = useId();
  const cityId = useId();
  const capId = useId();
  const [name, setName] = useState("");
  const [city, setCity] = useState("");
  const [cap, setCap] = useState("");
  const [tried, setTried] = useState(false);
  const key = useRef(newIdempotencyKey());
  const capOk = cap.trim() === "" || /^\d{5}$/.test(cap.trim());
  const create = useMutation({
    mutationFn: async (body: ManualContextCreate) => {
      await ensureGuestSession();
      return api<SalesContext>("/sales-contexts/manual", { method: "POST", body, idempotencyKey: key.current });
    },
    onSuccess: (ctx) => {
      key.current = newIdempotencyKey();
      void qc.invalidateQueries({ queryKey: queryKeys.salesContextsAll });
      void qc.invalidateQueries({ queryKey: queryKeys.me });
      setName("");
      setCity("");
      setCap("");
      setTried(false);
      onCreated(ctx);
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (!name.trim() || !capOk) return;
    create.mutate({ storeName: name.trim(), city: city.trim() || null, postalCode: cap.trim() || null, channel: "physical", fulfillment: "in_store" });
  };
  return (
    <form className={styles.stack} onSubmit={submit} noValidate>
      <div className={f.field}>
        <label htmlFor={nameId} className={f.label}>
          Nome del negozio
        </label>
        <input id={nameId} className={f.input} value={name} maxLength={200} aria-invalid={tried && !name.trim()} onChange={(e) => setName(e.target.value)} placeholder="es. Alimentari sotto casa" />
        {tried && !name.trim() ? <p className={f.error}>Dai un nome al negozio.</p> : null}
      </div>
      <div className={styles.twoCols}>
        <div className={f.field}>
          <label htmlFor={cityId} className={f.label}>
            Comune <span className={styles.optional}>(facoltativo)</span>
          </label>
          <input id={cityId} className={f.input} value={city} maxLength={80} onChange={(e) => setCity(e.target.value)} />
        </div>
        <div className={f.field}>
          <label htmlFor={capId} className={f.label}>
            CAP <span className={styles.optional}>(facoltativo)</span>
          </label>
          <input id={capId} className={f.input} value={cap} inputMode="numeric" maxLength={5} aria-invalid={tried && !capOk} onChange={(e) => setCap(e.target.value)} />
          {tried && !capOk ? <p className={f.error}>Il CAP ha 5 cifre.</p> : null}
        </div>
      </div>
      <div className={f.actions}>
        <Button type="submit" disabled={create.isPending}>
          {create.isPending ? "Aggiungo…" : "Aggiungi negozio"}
        </Button>
        <Button variant="secondary" onClick={onCancel} disabled={create.isPending}>
          Annulla
        </Button>
      </div>
      {create.isError ? <ErrorState error={create.error} /> : null}
    </form>
  );
}

/**
 * «Boh, negozio e prezzi» asks one thing at a time (docs/decisions.md, «Negozio e prezzi, da
 * capo»): without a store, where one shops; with a store, what it is good for and what to do next,
 * and the way to another one only when «Cambia negozio» asks for it.
 */
export function StoresPage() {
  const { contexts, contextId: currentId, suggested, setContextId } = useStoreChoice();
  const access = useAccess();
  const qc = useQueryClient();
  const { hash } = useLocation();
  // «Trova un negozio vicino», from /scegli or the cost, comes here to look for one.
  const [changing, setChanging] = useState(hash === "#vicini");
  // One primary action per view (docs/design.md): the open form's «Aggiungi negozio» wins.
  const [adding, setAdding] = useState(false);
  const current = useQuery({ ...salesContextQuery(currentId ?? ""), enabled: !!currentId });
  const store = currentId ? current.data : undefined;

  // A store that disappeared (demo off, deleted: 404) or that needs an account is forgotten.
  // Any other error (offline in the shop, the server down) keeps it: it's still your store.
  const gone = !!currentId && current.error instanceof ApiError && (current.error.status === 404 || current.error.code === "ACCOUNT_REQUIRED");
  useEffect(() => {
    if (gone) setContextId("");
  }, [gone, setContextId]);

  // What was pressed goes away with the choice: the focus goes to what took its place.
  const card = useRef<HTMLElement>(null);
  const finder = useRef<HTMLElement>(null);
  const [moved, setMoved] = useState<"card" | "finder" | null>(null);
  const storeId = store?.id;
  useEffect(() => {
    const target = moved === "card" ? card.current : moved === "finder" ? finder.current : null;
    if (!target) return;
    target.focus({ preventScroll: true });
    target.scrollIntoView?.({ block: "nearest" });
    setMoved(null);
  }, [moved, storeId]);

  const use = (ctx: SalesContext) => {
    qc.setQueryData(queryKeys.salesContext(ctx.id), ctx);
    setContextId(ctx.id);
    setChanging(false);
    setAdding(false);
    setMoved("card");
  };
  // "" and not null: «none» is a choice, while null is who never chose (lib/preferences.ts).
  const useNone = () => {
    setContextId("");
    setChanging(false);
    setMoved("finder");
  };

  // Until it is known whether there is a store, neither half: one would take the place of the other.
  const waiting = access === "loading" || (currentId ? current.isPending || gone : contexts.isPending);
  const looking = !waiting && (!currentId || changing || (!store && current.isError));
  const stores = contexts.data?.items ?? [];

  // The finder appears too late for the router's own scroll to the hash.
  useEffect(() => {
    if (looking && hash === "#vicini") finder.current?.scrollIntoView?.({ block: "start" });
  }, [looking, hash]);

  return (
    <Reading>
      <PageHeader title="Boh, negozio e prezzi" lead="Dicci dove fai la spesa: con i prezzi di quel negozio calcoliamo quanto costano le ricette e le liste." />
      <div className={styles.storesPage}>
        {waiting ? <Loading /> : null}
        {!waiting && currentId && !store && current.isError ? <ErrorState error={current.error} onRetry={() => void current.refetch()} /> : null}
        {!waiting && store ? (
          <CurrentStore
            ctx={store}
            section={card}
            suggested={suggested}
            canPrice={access === "account"}
            othersPriced={stores.some((c) => c.id !== store.id && !!c.coverage?.pricedProducts)}
            changing={changing}
            onChange={() => setChanging((v) => !v)}
          />
        ) : null}

        {looking ? (
          <section ref={finder} tabIndex={-1} id="vicini" className={styles.findStore} aria-labelledby="find-store">
            <h2 id="find-store" className={styles.sectionTitle}>
              {currentId ? "Scegli un altro negozio" : "Dove fai la spesa?"}
            </h2>
            {contexts.isError ? <ErrorState error={contexts.error} onRetry={() => void contexts.refetch()} /> : null}
            <StoreFinder stores={stores} currentId={currentId} canSearch={access === "account"} primary={!currentId && !adding} onUse={use} />
            {access === "account" ? (
              <OpenInPlace label="Aggiungi un tuo negozio" lead="Lo vedi solo tu. Poi potrai inserire i prezzi che leggi sullo scaffale o sullo scontrino." onOpenChange={setAdding}>
                {(close) => <AddStoreForm onCreated={use} onCancel={close} />}
              </OpenInPlace>
            ) : (
              /* Nearby stores and private stores need an account; public ones stay open to everybody. */
              <SignInPanel title={GATES.stores.title} compact>
                {GATES.stores.text}
              </SignInPanel>
            )}
            {currentId ? (
              <Button variant="secondary" className={`${styles.none} fill-narrow`} onClick={useNone}>
                Non usare un negozio
              </Button>
            ) : null}
          </section>
        ) : null}

        <div className={styles.sources}>
          <p className={f.hint}>I prezzi vengono da cataloghi ancora da verificare, oppure li inserisci tu. Nessuno si aggiorna da solo.</p>
          <ButtonLink variant="secondary" className="fill-narrow" to="/fonti">
            Da dove vengono i dati
          </ButtonLink>
        </div>
      </div>
    </Reading>
  );
}
