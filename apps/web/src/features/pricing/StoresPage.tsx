import type { ManualContextCreate, SalesContext } from "@boh/contracts";
import { normaliseShopText } from "@boh/domain";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Store } from "lucide-react";
import { type FormEvent, type ReactNode, type RefObject, useEffect, useId, useRef, useState } from "react";
import { useLocation } from "react-router";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { OpenInPlace } from "../../components/ui/OpenInPlace.tsx";
import { Badge, PageHeader } from "../../components/ui/Page.tsx";
import { Pieces } from "../../components/ui/Pieces.tsx";
import { ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError, newIdempotencyKey } from "../../lib/api.ts";
import { useWideScreen } from "../../lib/hooks.ts";
import { ensureGuestSession, queryKeys, salesContextQuery } from "../../lib/queries.ts";
import { GATES, SignInPanel } from "../account/AccountGate.tsx";
import { useAccess } from "../account/account.ts";
import { useStoreChoice } from "../decide/resolved.ts";
import f from "../forms.module.css";
import { contextName, contextPlace, coverageLabel, ONLY_STORE_HINT } from "./labels.ts";
import { PriceMeter } from "./PriceMeter.tsx";
import { StoreFinder } from "./StoreFinder.tsx";
import { freshLabel, fullerThan, fullName, LEVEL_LABEL, priceLevel } from "./storeGroups.ts";
import styles from "./stores.module.css";

/** How complete its prices are, in a sentence that says what to expect of the sums. */
function pricesNow(ctx: SalesContext, canPrice: boolean): string {
  const foods = coverageLabel(ctx);
  switch (priceLevel(ctx)) {
    case 3:
      return `${foods}: a poche ricette può mancarne uno.`;
    case 2:
      return `${foods}: a diverse ricette può mancarne uno.`;
    case 1:
      return `Solo ${foods}: a molte ricette ne manca qualcuno.`;
    default:
      return `Qui non c'è ancora nessun prezzo, quindi non possiamo dirti quanto spendi. ${canPrice ? "Inserisci quelli che vedi quando fai la spesa, anche pochi alla volta" : "Con un account li inserisci tu"}.`;
  }
}

/** With room, the other stores are in view under the one in use, without a button to open them. */
const WITH_THE_OTHERS = "(min-width: 768px)";

function CurrentStore({
  ctx,
  section,
  suggested,
  canPrice,
  fuller,
  second,
}: {
  ctx: SalesContext;
  section: RefObject<HTMLElement | null>;
  suggested: boolean;
  canPrice: boolean;
  /** Another store of its chain, with many more prices. */
  fuller: SalesContext | null;
  /** The button beside the next step. */
  second: ReactNode;
}) {
  const empty = !ctx.coverage?.pricedProducts;
  // «Esselunga Borgo Finto» already says the chain.
  const place = contextPlace(ctx).filter((part) => !normaliseShopText(contextName(ctx)).startsWith(normaliseShopText(part)));
  const level = priceLevel(ctx);
  const fresh = freshLabel(ctx);
  return (
    <section ref={section} tabIndex={-1} className={`${styles.current} brand-surface`} aria-labelledby="current-store">
      <div className={styles.currentStore}>
        <h2 className={styles.currentLabel} id="current-store">
          <Icon as={Store} size={18} />
          Il tuo negozio
        </h2>
        <p className={styles.currentName}>
          {contextName(ctx)} {ctx.dataMode === "demo" ? <Badge tone="demo">Demo: prezzi inventati</Badge> : null}
        </p>
        {place.length ? <Pieces className={styles.currentPlace} parts={place} /> : null}
      </div>
      <div className={styles.currentPrices}>
        <p className={styles.currentLevel}>
          <PriceMeter level={level} large />
          {LEVEL_LABEL[level]}
        </p>
        <p>{pricesNow(ctx, canPrice)}</p>
        {fresh ? <p className={styles.currentFresh}>{fresh}.</p> : null}
        {fuller ? (
          <p>
            Nella stessa catena «{fullName(fuller)}» è più completo: {coverageLabel(fuller)}.
          </p>
        ) : null}
        {suggested ? <p className={styles.currentFresh}>{ONLY_STORE_HINT}</p> : null}
      </div>
      <div className={`fill-rows ${styles.currentActions}`}>
        {empty && canPrice ? (
          <ButtonLink variant="accent" to={`/negozi/${ctx.id}#prezzo`}>
            Inserisci un prezzo
          </ButtonLink>
        ) : (
          <ButtonLink variant="accent" to={`/negozi/${ctx.id}`}>
            Vedi i prezzi
          </ButtonLink>
        )}
        {second}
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
 * capo» and «I negozi, più belli»): without a store, where one shops; with a store, what it is good
 * for and what to do next, under it the other stores by chain; on a phone those come only when
 * «Cambia negozio» asks for them.
 */
export function StoresPage() {
  const { contexts, contextId: currentId, suggested, setContextId } = useStoreChoice();
  const access = useAccess();
  const qc = useQueryClient();
  const { hash } = useLocation();
  const roomy = useWideScreen(WITH_THE_OTHERS);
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
  const looking = !waiting && (!currentId || changing || roomy || (!store && current.isError));
  const stores = contexts.data?.items ?? [];

  // The finder appears too late for the router's own scroll to the hash.
  const scrolled = useRef(false);
  useEffect(() => {
    if (!looking || hash !== "#vicini" || scrolled.current) return;
    scrolled.current = true;
    finder.current?.scrollIntoView?.({ block: "start" });
  }, [looking, hash]);

  // Once used, it stays open when the screen gets narrow (a turned tablet): what is typed or found is not lost.
  const keepOpen = () => setChanging(true);

  const canSearch = access === "account";
  const none = (
    <Button variant="quiet" onClick={useNone}>
      Non usare un negozio
    </Button>
  );

  return (
    <>
      <PageHeader title="Boh, negozio e prezzi" lead="Con i prezzi del negozio dove fai la spesa calcoliamo quanto costano ricette e liste." />
      <div className={styles.storesPage}>
        {waiting ? <Loading /> : null}
        {!waiting && currentId && !store && current.isError ? <ErrorState error={current.error} onRetry={() => void current.refetch()} /> : null}
        {!waiting && store ? (
          <CurrentStore
            ctx={store}
            section={card}
            suggested={suggested}
            canPrice={canSearch}
            fuller={fullerThan(store, stores)}
            second={
              roomy ? (
                none
              ) : (
                <Button variant="secondary" aria-expanded={changing} onClick={() => setChanging((v) => !v)}>
                  Cambia negozio
                </Button>
              )
            }
          />
        ) : null}

        {looking ? (
          <section ref={finder} tabIndex={-1} id="vicini" className={styles.findStore} aria-labelledby="find-store" onClickCapture={keepOpen} onChangeCapture={keepOpen}>
            <StoreFinder
              // A choice made: the search starts afresh.
              key={currentId ?? ""}
              stores={stores}
              listed={contexts.isSuccess}
              currentId={currentId}
              canSearch={canSearch}
              primary={!currentId && !adding}
              onUse={use}
              notice={contexts.isError ? <ErrorState error={contexts.error} onRetry={() => void contexts.refetch()} /> : null}
              title={
                <div className={styles.question}>
                  <h2 id="find-store" className={styles.sectionTitle}>
                    {currentId ? "Scegli un altro negozio" : "Dove fai la spesa?"}
                  </h2>
                  <p className={f.hint}>Più prezzi conosciamo, più i conti sono precisi.</p>
                </div>
              }
            >
              {canSearch ? (
                <OpenInPlace label="Non c'è? Aggiungilo tu" lead="Lo vedi solo tu. Poi potrai inserire i prezzi che leggi sullo scaffale o sullo scontrino." onOpenChange={setAdding}>
                  {(close) => <AddStoreForm onCreated={use} onCancel={close} />}
                </OpenInPlace>
              ) : (
                /* Nearby stores and private stores need an account; public ones stay open to everybody. */
                <SignInPanel title={GATES.stores.title} compact>
                  {GATES.stores.text}
                </SignInPanel>
              )}
              {currentId && !(store && roomy) ? none : null}
            </StoreFinder>
          </section>
        ) : null}

        <p className={`${f.hint} ${styles.sources}`}>I prezzi delle catene vengono dai loro siti e volantini, una volta alla settimana. Altri vengono da cataloghi caricati, altri ancora li inserisci tu.</p>
      </div>
    </>
  );
}
