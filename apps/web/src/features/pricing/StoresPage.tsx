import { type ManualContextCreate, SALES_CONTEXTS_MAX, type SalesContext } from "@boh/contracts";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { More, useFirstNewRow } from "../../components/ui/More.tsx";
import { OpenInPlace } from "../../components/ui/OpenInPlace.tsx";
import { Badge, PageHeader, Reading } from "../../components/ui/Page.tsx";
import { Empty, ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError, newIdempotencyKey } from "../../lib/api.ts";
import { useDebounced } from "../../lib/hooks.ts";
import { ensureGuestSession, queryKeys, salesContextQuery, salesContextsQuery } from "../../lib/queries.ts";
import { GATES, SignInPanel } from "../account/AccountGate.tsx";
import { useAccess } from "../account/account.ts";
import { useStoreChoice } from "../decide/resolved.ts";
import f from "../forms.module.css";
import { contextDetails, contextName, coverageLabel, ONLY_STORE_HINT } from "./labels.ts";
import { NearbyStores, STORES_STEP } from "./NearbyStores.tsx";
import styles from "./pricing.module.css";

function ContextBadges({ ctx }: { ctx: SalesContext }) {
  return (
    <>
      {ctx.dataMode === "demo" ? <Badge tone="demo">Demo</Badge> : null}
      {ctx.osmId ? <Badge>Scelto vicino a te</Badge> : ctx.scope === "private" ? <Badge>Aggiunto da te</Badge> : null}
      <Badge tone={ctx.coverage?.pricedProducts ? "success" : "muted"}>{coverageLabel(ctx)}</Badge>
    </>
  );
}

function CurrentStore({ id, picked, suggested, onClear }: { id: string; picked: boolean; suggested: boolean; onClear: () => void }) {
  const ctx = useQuery(salesContextQuery(id));
  const section = useRef<HTMLElement>(null);
  const ready = ctx.data !== undefined;
  // Picked from the list, where its row just went away: the focus follows the store up here.
  useEffect(() => {
    if (picked && ready) section.current?.focus();
  }, [picked, ready, id]);
  // A store that disappeared (demo off, deleted: 404) or that needs an account is forgotten.
  // Any other error (offline in the shop, the server down) keeps it: it's still your store.
  const gone = ctx.error instanceof ApiError && (ctx.error.status === 404 || ctx.error.code === "ACCOUNT_REQUIRED");
  useEffect(() => {
    if (gone) onClear();
  }, [gone, onClear]);
  if (!ctx.data) return ctx.isError && !gone ? <ErrorState error={ctx.error} onRetry={() => void ctx.refetch()} /> : null;
  return (
    <section ref={section} tabIndex={-1} className={styles.current} aria-labelledby="current-store">
      <p className={styles.eyebrow} id="current-store">
        Il tuo negozio per le stime
      </p>
      <p className={styles.currentName}>{contextName(ctx.data)}</p>
      <p className={f.hint}>{contextDetails(ctx.data)}</p>
      {suggested ? <p className={f.hint}>{ONLY_STORE_HINT}</p> : null}
      <div className={styles.badges}>
        <ContextBadges ctx={ctx.data} />
      </div>
      <div className="fill-rows">
        <ButtonLink to={`/negozi/${ctx.data.id}`}>Vedi e inserisci prezzi</ButtonLink>
        <Button variant="secondary" onClick={onClear}>
          Non usare un negozio
        </Button>
      </div>
    </section>
  );
}

/** The stores of the list, a few at a time. */
function StoreList({ items, q, currentId, onUse, busy }: { items: SalesContext[]; q: string; currentId: string | null; onUse: (id: string) => void; busy: boolean }) {
  const [limit, setLimit] = useState(STORES_STEP);
  // The store in use is already at the top of the page; a filter looks for it like any other.
  const others = q ? items : items.filter((ctx) => ctx.id !== currentId);
  const shown = others.slice(0, limit);
  const rows = useFirstNewRow<HTMLUListElement>(shown.length, q);
  // Past the most the server answers with, only the filter finds the others.
  const cut = items.length >= SALES_CONTEXTS_MAX;
  if (others.length === 0) return <p className={f.hint}>Per ora c'è solo quello che usi già.</p>;
  return (
    <>
      <ul ref={rows.ref} className={styles.storeList} aria-label="Negozi" aria-busy={busy}>
        {shown.map((ctx) => {
          const isCurrent = ctx.id === currentId;
          return (
            <li key={ctx.id} tabIndex={-1} className={styles.store} data-current={isCurrent || undefined}>
              <div className={styles.storeText}>
                <Link to={`/negozi/${ctx.id}`} className={styles.storeName}>
                  {contextName(ctx)}
                </Link>
                <p className={f.hint}>{contextDetails(ctx)}</p>
                <div className={styles.badges}>
                  <ContextBadges ctx={ctx} />
                </div>
              </div>
              <div className={styles.storeActions}>
                {isCurrent ? (
                  <Badge tone="success">In uso</Badge>
                ) : (
                  <Button variant="secondary" onClick={() => onUse(ctx.id)} aria-label={`Usa ${contextName(ctx)} per le stime`}>
                    Usa questo
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <More
        shown={shown.length}
        total={others.length}
        atLeast={cut}
        what="negozi"
        onMore={() => {
          rows.mark();
          setLimit((l) => l + STORES_STEP);
        }}
      />
      {cut && shown.length === others.length ? <p className={f.hint}>Qui ne arrivano al massimo {SALES_CONTEXTS_MAX}: gli altri li trovi con il filtro.</p> : null}
      <p className="visually-hidden" role="status">
        {`Ne vedi ${shown.length} su ${cut ? "almeno " : ""}${others.length}`}
      </p>
    </>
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

export function StoresPage() {
  const [params, setParams] = useSearchParams();
  const [text, setText] = useState(params.get("q") ?? "");
  const q = useDebounced(text.trim(), 300);
  const inputId = useId();
  const { contextId: currentId, suggested, setContextId: setCurrentId } = useStoreChoice();
  const access = useAccess();
  useEffect(() => {
    setParams(q ? { q } : {}, { replace: true, preventScrollReset: true });
  }, [q, setParams]);
  const contexts = useQuery({ ...salesContextsQuery(q), placeholderData: keepPreviousData });
  const [picked, setPicked] = useState<string | null>(null);
  // "" and not null: «none» is a choice, while null is who never chose (lib/preferences.ts).
  const clear = () => setCurrentId("");
  const use = (id: string) => {
    setPicked(id);
    setCurrentId(id);
  };
  // One primary action per view (docs/design.md): the open form's «Aggiungi negozio» wins.
  const [adding, setAdding] = useState(false);

  return (
    <Reading>
      <PageHeader
        title="Boh, negozio e prezzi"
        lead="Scegli dove fai la spesa: il costo delle ricette lo calcoliamo con i prezzi di quel negozio. Un prezzo vale solo dove l'hai visto."
      />
      {currentId ? <CurrentStore id={currentId} picked={picked === currentId} suggested={suggested} onClear={clear} /> : null}

      {/* Nearby stores and private stores need an account; public ones stay open to everybody. */}
      {access === "account" ? (
        <NearbyStores currentId={currentId} onChosen={(ctx) => setCurrentId(ctx.id)} primary={!currentId && !adding} />
      ) : access === "visitor" ? (
        <div className={styles.nearby}>
          <SignInPanel title={GATES.stores.title} compact>
            {GATES.stores.text}
          </SignInPanel>
        </div>
      ) : null}

      <section className={styles.allStores} aria-labelledby="all-stores-title">
        <h2 id="all-stores-title" className={styles.sectionTitle}>
          I negozi nell'elenco
        </h2>
        <div className={f.form} role="search" aria-label="Filtra i negozi nell'elenco">
          <div className={f.field}>
            <label htmlFor={inputId} className={f.label}>
              Filtra per nome, comune o CAP
            </label>
            <input id={inputId} className={f.input} type="search" value={text} onChange={(e) => setText(e.target.value)} maxLength={80} placeholder="es. Milano, 20121 o Bottega" />
          </div>
        </div>
        {contexts.isPending ? (
          <Loading />
        ) : contexts.isError ? (
          <ErrorState error={contexts.error} onRetry={() => void contexts.refetch()} />
        ) : contexts.data.items.length === 0 ? (
          <Empty title={q ? "Nessun negozio trovato" : "Nessun negozio per ora"} art={q ? "search" : "store"}>
            {access === "account"
              ? "Trova un negozio vicino qui sopra, oppure aggiungine uno a mano. I prezzi dei negozi che aggiungi li inserisci tu."
              : "Con un account trovi i negozi vicini e inserisci i prezzi a mano."}
          </Empty>
        ) : (
          <StoreList key={q} items={contexts.data.items} q={q} currentId={currentId} onUse={use} busy={contexts.isFetching} />
        )}
        {access === "account" ? (
          <OpenInPlace label="Aggiungi un tuo negozio" lead="Lo vedi solo tu. Poi potrai inserire i prezzi che leggi sullo scaffale o sullo scontrino." onOpenChange={setAdding}>
            {(close) => (
              <AddStoreForm
                onCreated={(ctx) => {
                  setCurrentId(ctx.id);
                  close();
                }}
                onCancel={close}
              />
            )}
          </OpenInPlace>
        ) : null}
      </section>
      <div className={styles.sources}>
        <p className={f.notice}>
          Alcuni prezzi vengono da cataloghi caricati e ancora da verificare, altri li inserisci tu. Nessuno si aggiorna da solo. Quelli dei negozi demo sono inventati.
        </p>
        <ButtonLink variant="secondary" className="fill-narrow" to="/fonti">
          Da dove vengono i dati
        </ButtonLink>
      </div>
    </Reading>
  );
}
