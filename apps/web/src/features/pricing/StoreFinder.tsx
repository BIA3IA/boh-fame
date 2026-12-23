import {
  type Coordinates,
  NEARBY_RADII_KM,
  type NearbyResult,
  type NearbySearch,
  type NearbyStore,
  type RadiusKm,
  SALES_CONTEXTS_MAX,
  type SalesContext,
} from "@boh/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { LocateFixed } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { Button } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { More, useFirstNewRow } from "../../components/ui/More.tsx";
import { Badge } from "../../components/ui/Page.tsx";
import { Pieces } from "../../components/ui/Pieces.tsx";
import { Segmented } from "../../components/ui/Segmented.tsx";
import { Empty, ErrorState } from "../../components/ui/Status.tsx";
import { api } from "../../lib/api.ts";
import { queryKeys } from "../../lib/queries.ts";
import f from "../forms.module.css";
import { observedLabel } from "./format.ts";
import { contextName, contextPlace, coverageLabel, distanceLabel, SHOP_KIND } from "./labels.ts";
import styles from "./pricing.module.css";

/** How many shops a list shows, and how many more each «Mostra altri» brings. */
const STORES_STEP = 5;

/** Where the last search was centred: kept in memory only, to search again with another radius. */
type Origin = { position: Coordinates; label: string | null } | { place: string };

/** Three decimals (about 100 m): enough for «a 350 m», and nothing more precise leaves the browser. */
const round3 = (v: number) => Math.round(v * 1000) / 1000;

const GEO_ERRORS: Record<number, string> = {
  1: "Non abbiamo il permesso di usare la posizione. Puoi scrivere il comune o il CAP.",
  2: "Non riusciamo a capire dove sei. Scrivi il comune o il CAP.",
  3: "La posizione ci sta mettendo troppo. Riprova, oppure scrivi il comune o il CAP.",
};

/** Asked only when the person presses the button: that is when the browser asks for consent. */
function currentPosition(): Promise<Coordinates> {
  return new Promise((resolve, reject) => {
    if (!("geolocation" in navigator)) {
      reject(new Error("Questo browser non sa dirci dove sei. Scrivi il comune o il CAP."));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: round3(p.coords.latitude), lon: round3(p.coords.longitude) }),
      (err) => reject(new Error(GEO_ERRORS[err.code] ?? GEO_ERRORS[2])),
      { enableHighAccuracy: false, timeout: 15_000, maximumAge: 5 * 60_000 },
    );
  });
}

const fold = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

const priced = (ctx: SalesContext) => (ctx.coverage?.pricedProducts ?? 0) > 0;

/** The stores with every word typed somewhere in their name or place, the ones with prices first. */
export function matchingStores(stores: readonly SalesContext[], text: string): SalesContext[] {
  const words = fold(text).split(/[\s,;]+/).filter(Boolean);
  return stores
    .filter((ctx) => {
      const about = fold([ctx.storeName, ctx.retailerName, ctx.address, ctx.city, ctx.postalCode, ctx.area].filter(Boolean).join(" "));
      return words.every((w) => about.includes(w));
    })
    .sort((a, b) => Number(priced(b)) - Number(priced(a)));
}

/** One store of a list: what it is on the left, «Usa» on the right. */
function StoreRow({ name, facts, inUse, action }: { name: ReactNode; facts: ReactNode[]; inUse: boolean; action: ReactNode }) {
  return (
    <li tabIndex={-1} className={styles.store}>
      <div className={styles.storeText}>
        {name}
        <Pieces className={styles.storeFacts} parts={facts} />
      </div>
      {inUse ? <Badge tone="success">In uso</Badge> : action}
    </li>
  );
}

/** The stores the site already knows: public ones and one's own. */
function KnownStores({
  items,
  currentId,
  cut,
  focus,
  onUse,
}: {
  items: SalesContext[];
  currentId: string | null;
  cut: boolean;
  /** Back from the shops nearby: the button pressed is gone, the list takes the focus. */
  focus: boolean;
  onUse: (ctx: SalesContext) => void;
}) {
  const titleId = useId();
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    if (focus) section.current?.focus();
    // Only when it appears.
  }, []);
  const [limit, setLimit] = useState(STORES_STEP);
  const shown = items.slice(0, limit);
  const rows = useFirstNewRow<HTMLUListElement>(shown.length, "");
  return (
    <section ref={section} tabIndex={-1} className={styles.results} aria-labelledby={titleId}>
      <h3 id={titleId} className={styles.resultsTitle}>
        Tutti i negozi
      </h3>
      <ul ref={rows.ref} className={styles.storeList} aria-label="Negozi">
        {shown.map((ctx) => (
          <StoreRow
            key={ctx.id}
            inUse={ctx.id === currentId}
            name={
              <span className={styles.storeHead}>
                <Link to={`/negozi/${ctx.id}`} className={styles.storeName}>
                  {contextName(ctx)}
                </Link>
                {ctx.dataMode === "demo" ? <Badge tone="demo">Demo</Badge> : null}
              </span>
            }
            facts={[
              ...contextPlace(ctx),
              <span className={priced(ctx) ? styles.hasPrices : undefined}>{coverageLabel(ctx)}</span>,
              ctx.scope === "private" ? "Lo vedi solo tu" : null,
            ].filter(Boolean)}
            action={
              <Button variant="secondary" onClick={() => onUse(ctx)} aria-label={`Usa ${contextName(ctx)} per le stime`}>
                Usa
              </Button>
            }
          />
        ))}
      </ul>
      <More
        shown={shown.length}
        total={items.length}
        atLeast={cut}
        what="negozi"
        onMore={() => {
          rows.mark();
          setLimit((l) => l + STORES_STEP);
        }}
      />
      <p className="visually-hidden" role="status">
        {`Ne vedi ${shown.length} su ${cut ? "almeno " : ""}${items.length}`}
      </p>
    </section>
  );
}

/**
 * The one place to pick a store (docs/decisions.md, «Negozio e prezzi, da capo»): a single field.
 * While one types, the stores already known are narrowed down here, in the browser; «Cerca» or the
 * position ask OpenStreetMap, through our API, for the shops around (accounts only). What is typed
 * can be a home address: it never goes in a URL.
 */
export function StoreFinder({
  stores,
  listed,
  currentId,
  canSearch,
  primary,
  onUse,
  title,
  notice,
  children,
}: {
  stores: readonly SalesContext[];
  /** Whether the list was read: before that, «there is none» would be a guess. */
  listed: boolean;
  currentId: string | null;
  canSearch: boolean;
  /** Whether the position may be the filled button of the page. */
  primary: boolean;
  onUse: (ctx: SalesContext) => void;
  /** The question, over the field. */
  title: ReactNode;
  /** Something to say above the last buttons, e.g. that the list could not be read. */
  notice: ReactNode;
  /** Other ways to have a store: buttons in one row. */
  children: ReactNode;
}) {
  const qc = useQueryClient();
  const inputId = useId();
  const [text, setText] = useState("");
  const [radiusKm, setRadiusKm] = useState<RadiusKm>(2);
  const [origin, setOrigin] = useState<Origin | null>(null);
  const [locating, setLocating] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [returned, setReturned] = useState(false);

  const search = useMutation({
    mutationFn: (body: NearbySearch) => api<NearbyResult>("/nearby-stores/search", { method: "POST", body }),
  });
  const choose = useMutation({
    mutationFn: (osmId: string) => api<SalesContext>("/nearby-stores/choose", { method: "POST", body: { osmId } }),
    onSuccess: (ctx) => {
      void qc.invalidateQueries({ queryKey: queryKeys.salesContextsAll });
      onUse(ctx);
    },
  });

  const run = (next: Origin, radius: RadiusKm = radiusKm) => {
    setOrigin(next);
    setProblem(null);
    choose.reset();
    search.mutate("place" in next ? { place: next.place, radiusKm: radius } : { position: next.position, label: next.label, radiusKm: radius });
  };
  const forget = () => {
    setOrigin(null);
    setProblem(null);
    search.reset();
    choose.reset();
  };

  const locate = async () => {
    forget();
    setText("");
    setLocating(true);
    try {
      run({ position: await currentPosition(), label: null });
    } catch (err) {
      setProblem(err instanceof Error ? err.message : GEO_ERRORS[2]!);
    } finally {
      setLocating(false);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!canSearch) return;
    if (text.trim().length < 2) {
      forget();
      setProblem("Scrivi un comune, un indirizzo o un CAP.");
      return;
    }
    run({ place: text.trim() });
  };

  const busy = locating || search.isPending;
  const result = origin && !search.isPending && !search.isError ? search.data : undefined;
  const typed = text.trim();
  // The store in use is already at the top of the page; what is typed looks for it like any other.
  const known = matchingStores(stores, typed).filter((ctx) => (typed !== "" || ctx.id !== currentId));
  const cut = stores.length >= SALES_CONTEXTS_MAX;

  return (
    <>
      <div className={styles.ask}>
        {title}
        {/* A visitor only narrows the list down: with a short one there is nothing to look for. */}
        {canSearch || stores.length > STORES_STEP ? (
          <form className={styles.finder} role="search" aria-label="Cerca un negozio" onSubmit={submit} noValidate>
            <div className={styles.place}>
              <label htmlFor={inputId} className={f.label}>
                {canSearch ? "Comune, indirizzo o CAP" : "Nome, comune o CAP"}
              </label>
              <div className={styles.placeRow}>
                <input
                  id={inputId}
                  className={f.input}
                  type="search"
                  value={text}
                  maxLength={120}
                  autoComplete="off"
                  readOnly={locating}
                  placeholder="es. Roccaverano"
                  onChange={(e) => {
                    setText(e.target.value);
                    setReturned(false);
                    // Those were the shops of another place.
                    if (origin || problem) forget();
                  }}
                />
                {canSearch ? (
                  <Button type="submit" variant="secondary" disabled={busy}>
                    Cerca
                  </Button>
                ) : null}
              </div>
            </div>
            {canSearch ? (
              <Button variant={primary ? "primary" : "secondary"} className={styles.locate} onClick={() => void locate()} disabled={busy}>
                <Icon as={LocateFixed} size={18} />
                {locating ? "Cerco dove sei…" : "Usa la mia posizione"}
              </Button>
            ) : null}
            {canSearch ? <p className={`${f.hint} ${styles.finderNote}`}>La posizione serve solo a questa ricerca: non la salviamo.</p> : null}
          </form>
        ) : null}

        {problem ? (
          <p className={f.error} role="alert">
            {problem}
          </p>
        ) : null}
      </div>

      <div className={styles.answers}>
        {/* One short line for screen readers when the results change, not the whole list. */}
        <p className="visually-hidden" role="status">
          {result ? (result.items.length === 1 ? "1 negozio trovato" : `${result.items.length} negozi trovati`) : typed && !origin && known.length ? (known.length === 1 ? "1 negozio in elenco" : `${known.length} negozi in elenco`) : ""}
        </p>
        {/* One list at a time: the shops of a place, or the ones the site knows. */}
        {origin ? (
          <section className={styles.results} aria-label="Negozi trovati">
            <div className={styles.resultsHead}>
              <h3 className={styles.resultsTitle}>{!result ? "Cerco i negozi" : result.origin.label ? `Vicino a ${result.origin.label}` : "Vicino a te"}</h3>
              {/* It stays while the shops are read again, and keeps the focus. */}
              <Segmented
                label="Quanto lontano"
                options={NEARBY_RADII_KM.map((r) => ({ value: String(r), label: `${r} km` }))}
                value={String(radiusKm)}
                pending={busy}
                onChange={(v) => {
                  const r = NEARBY_RADII_KM.find((x) => String(x) === v)!;
                  setRadiusKm(r);
                  run(origin, r);
                }}
              />
            </div>
            {search.isPending ? (
              <p className={f.hint} role="status">
                Un attimo…
              </p>
            ) : search.isError ? (
              <ErrorState error={search.error} onRetry={() => run(origin)} />
            ) : result ? (
              <NearbyList
                // Another search starts again from its first shops.
                key={search.submittedAt}
                result={result}
                currentId={currentId}
                onPick={(s) => choose.mutate(s.osmId)}
                picking={choose.isPending ? choose.variables : null}
                onAlternative={(a) => run({ position: a.position, label: a.label })}
              />
            ) : null}
            {choose.isError ? <ErrorState error={choose.error} /> : null}
          </section>
        ) : known.length > 0 ? (
          <KnownStores key={typed} items={known} currentId={currentId} cut={cut} focus={returned && !typed} onUse={onUse} />
        ) : problem || !listed ? null : typed ? (
          <p className={f.hint} role="status">
            {canSearch ? "Nell'elenco non c'è. Premi «Cerca» per vedere i negozi di quella zona." : "Nessun negozio trovato: prova con un altro nome o comune."}
          </p>
        ) : stores.length === 0 && !canSearch ? (
          <Empty title="Nessun negozio per ora" art="store">
            Con un account trovi i negozi vicini e inserisci i prezzi a mano.
          </Empty>
        ) : null}
        {notice}
        <div className={`fill-rows ${styles.otherWays}`}>
          {origin && stores.length > 0 ? (
            <Button
              variant="secondary"
              onClick={() => {
                forget();
                setText("");
                setReturned(true);
              }}
            >
              Torna a tutti i negozi
            </Button>
          ) : null}
          {children}
        </div>
      </div>
    </>
  );
}

function NearbyList({
  result,
  currentId,
  onPick,
  picking,
  onAlternative,
}: {
  result: NearbyResult;
  currentId: string | null;
  onPick: (s: NearbyStore) => void;
  picking: string | null | undefined;
  onAlternative: (a: NearbyResult["alternatives"][number]) => void;
}) {
  const n = result.items.length;
  const [limit, setLimit] = useState(STORES_STEP);
  const shown = result.items.slice(0, limit);
  const rows = useFirstNewRow<HTMLUListElement>(shown.length, "");
  return (
    <>
      {n === 0 ? (
        <Empty title={`Nessun negozio entro ${result.radiusKm} km`} art="search">
          {result.radiusKm < 5 ? "Prova a cercare più lontano, " : "Prova un altro posto, "}
          oppure aggiungi il negozio a mano qui sotto.
        </Empty>
      ) : (
        <>
          <ul ref={rows.ref} className={styles.storeList} aria-label="Negozi vicini">
            {shown.map((s) => (
              <StoreRow
                key={s.osmId}
                inUse={s.contextId !== null && s.contextId === currentId}
                name={<p className={styles.storeName}>{s.name}</p>}
                facts={[
                  <data className="num" value={s.distanceMeters}>
                    {distanceLabel(s.distanceMeters)}
                  </data>,
                  s.brand && s.brand !== s.name ? s.brand : null,
                  s.kind === "convenience" ? SHOP_KIND[s.kind] : null,
                  s.address,
                  s.city,
                ].filter(Boolean)}
                action={
                  // A shop we have no prices for only says that it exists (docs/decisions.md, «Un listino per catena»).
                  !s.hasPrices && s.contextId === null ? (
                    <span className={f.hint}>Nessun prezzo</span>
                  ) : (
                    <Button variant="secondary" onClick={() => onPick(s)} disabled={!!picking} aria-label={`Usa ${s.name}${s.address ? `, ${s.address}` : ""} per le stime`}>
                      {picking === s.osmId ? "Un attimo…" : "Usa"}
                    </Button>
                  )
                }
              />
            ))}
          </ul>
          <More
            shown={shown.length}
            total={n}
            atLeast={result.truncated}
            what="negozi vicini"
            onMore={() => {
              rows.mark();
              setLimit((l) => l + STORES_STEP);
            }}
          />
        </>
      )}
      {result.alternatives.length ? (
        <div className={styles.otherPlaces}>
          <p className={f.hint}>Non è il posto giusto?</p>
          <div className="fill-rows">
            {result.alternatives.map((a) => (
              <Button key={a.label} variant="secondary" onClick={() => onAlternative(a)}>
                {a.label}
              </Button>
            ))}
          </div>
        </div>
      ) : null}
      <p className={styles.credit}>
        Negozi da{" "}
        <a href={result.attribution.url} target="_blank" rel="noreferrer">
          {result.attribution.text}
        </a>{" "}
        (licenza {result.attribution.licence}), dati letti il {observedLabel(result.dataFetchedAt, "date")}.
      </p>
    </>
  );
}
