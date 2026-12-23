import { type Coordinates, NEARBY_RADII_KM, type NearbyResult, type NearbySearch, type NearbyStore, type RadiusKm, type SalesContext } from "@boh/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { LocateFixed, Search } from "lucide-react";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { useLocation } from "react-router";
import { Chip } from "../../components/ui/Controls.tsx";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { More, useFirstNewRow } from "../../components/ui/More.tsx";
import { Badge } from "../../components/ui/Page.tsx";
import { Empty, ErrorState } from "../../components/ui/Status.tsx";
import { api } from "../../lib/api.ts";
import { queryKeys } from "../../lib/queries.ts";
import { DOT } from "../../lib/text.ts";
import f from "../forms.module.css";
import { observedLabel } from "./format.ts";
import { distanceLabel, NEARBY_PRICES_NOTE, SHOP_KIND } from "./labels.ts";
import styles from "./pricing.module.css";

/** How many shops a list shows, and how many more each «Mostra altri» brings. */
export const STORES_STEP = 5;

/** Where the last search was centred: kept in memory only, to search again with another radius. */
type Origin = { position: Coordinates; label: string | null } | { place: string };

/** Three decimals (about 100 m): enough for «a 350 m», and nothing more precise leaves the browser. */
const round3 = (v: number) => Math.round(v * 1000) / 1000;

const GEO_ERRORS: Record<number, string> = {
  1: "Non abbiamo il permesso di usare la posizione. Puoi scrivere il comune o il CAP qui sotto.",
  2: "Non riusciamo a capire dove sei. Scrivi il comune o il CAP qui sotto.",
  3: "La posizione ci sta mettendo troppo. Riprova, oppure scrivi il comune o il CAP.",
};

/** Asked only when the person presses the button: that is when the browser asks for consent. */
function currentPosition(): Promise<Coordinates> {
  return new Promise((resolve, reject) => {
    if (!("geolocation" in navigator)) {
      reject(new Error("Questo browser non sa dirci dove sei. Scrivi il comune o il CAP qui sotto."));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: round3(p.coords.latitude), lon: round3(p.coords.longitude) }),
      (err) => reject(new Error(GEO_ERRORS[err.code] ?? GEO_ERRORS[2])),
      { enableHighAccuracy: false, timeout: 15_000, maximumAge: 5 * 60_000 },
    );
  });
}

function storeLine(s: NearbyStore): string {
  return [s.brand && s.brand !== s.name ? s.brand : null, SHOP_KIND[s.kind], s.address, s.city].filter(Boolean).join(DOT);
}

/**
 * «Trova un negozio vicino» (docs/decisions.md, «Negozi vicini»): a position from the
 * browser or a typed place, the shops around it from OpenStreetMap (through our API),
 * and «Usa questo» to make one of them your store for the estimates.
 */
export function NearbyStores({ currentId, onChosen, primary }: { currentId: string | null; onChosen: (ctx: SalesContext) => void; primary: boolean }) {
  const qc = useQueryClient();
  const placeId = useId();
  const [place, setPlace] = useState("");
  const [radiusKm, setRadiusKm] = useState<RadiusKm>(2);
  const [origin, setOrigin] = useState<Origin | null>(null);
  const [locating, setLocating] = useState(false);
  const [geoError, setGeoError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<SalesContext | null>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const { hash } = useLocation();
  // «Trova un negozio vicino» from /scegli or the cost links here; the section appears only
  // once the account is known, too late for the router's own scroll to the hash.
  useEffect(() => {
    if (hash === "#vicini") sectionRef.current?.scrollIntoView?.({ block: "start" });
  }, [hash]);

  const search = useMutation({
    mutationFn: (body: NearbySearch) => api<NearbyResult>("/nearby-stores/search", { method: "POST", body }),
  });
  const choose = useMutation({
    mutationFn: (osmId: string) => api<SalesContext>("/nearby-stores/choose", { method: "POST", body: { osmId } }),
    onSuccess: (ctx) => {
      void qc.invalidateQueries({ queryKey: queryKeys.salesContextsAll });
      setChosen(ctx);
      onChosen(ctx);
    },
  });

  const run = (next: Origin, radius: RadiusKm = radiusKm) => {
    setOrigin(next);
    setChosen(null);
    choose.reset();
    search.mutate("place" in next ? { place: next.place, radiusKm: radius } : { position: next.position, label: next.label, radiusKm: radius });
  };

  const locate = async () => {
    setGeoError(null);
    setLocating(true);
    try {
      run({ position: await currentPosition(), label: null });
    } catch (err) {
      search.reset();
      setGeoError(err instanceof Error ? err.message : GEO_ERRORS[2]!);
    } finally {
      setLocating(false);
    }
  };

  const submitPlace = (e: FormEvent) => {
    e.preventDefault();
    setGeoError(null);
    if (place.trim().length < 2) {
      setGeoError("Scrivi un comune, un indirizzo o un CAP.");
      return;
    }
    run({ place: place.trim() });
  };

  const changeRadius = (r: RadiusKm) => {
    setRadiusKm(r);
    if (origin) run(origin, r);
  };

  const result = search.data;
  const busy = locating || search.isPending;
  // A chosen store is marked in the list until the next search.
  const contextOf = (s: NearbyStore) => (chosen && choose.variables === s.osmId ? chosen.id : s.contextId);

  return (
    <section ref={sectionRef} className={styles.nearby} aria-labelledby="nearby-title" id="vicini">
      <h2 id="nearby-title" className={styles.sectionTitle}>
        Trova un negozio vicino
      </h2>
      <p className={f.hint}>Supermercati e alimentari intorno a te, da OpenStreetMap. La posizione serve solo a questa ricerca: non la salviamo.</p>

      <div className={styles.nearbyControls}>
        <Button variant={primary ? "primary" : "secondary"} onClick={() => void locate()} disabled={busy}>
          <Icon as={LocateFixed} size={18} />
          {locating ? "Cerco dove sei…" : "Usa la mia posizione"}
        </Button>
        <form className={styles.placeForm} role="search" aria-label="Cerca vicino a un posto" onSubmit={submitPlace} noValidate>
          <label htmlFor={placeId} className={f.label}>
            Oppure scrivi un comune, un indirizzo o un CAP
          </label>
          <div className={styles.placeRow}>
            <input id={placeId} className={f.input} type="search" value={place} maxLength={120} placeholder="es. Roccaverano" onChange={(e) => setPlace(e.target.value)} />
            <Button type="submit" variant="secondary" disabled={busy}>
              <Icon as={Search} size={18} />
              Cerca
            </Button>
          </div>
        </form>
        <div className={styles.radius} role="group" aria-label="Quanto lontano">
          <span className={styles.radiusLabel} aria-hidden="true">
            Entro
          </span>
          {NEARBY_RADII_KM.map((r) => (
            <Chip key={r} pressed={radiusKm === r} onClick={() => changeRadius(r)} disabled={busy}>
              {r} km
            </Chip>
          ))}
        </div>
      </div>

      {/* One short line for screen readers when the results change, not the whole list. */}
      <p className="visually-hidden" role="status">
        {result && !search.isPending && !search.isError ? (result.items.length === 1 ? "1 negozio trovato" : `${result.items.length} negozi trovati`) : ""}
      </p>
      <div className={styles.nearbyResults}>
        {geoError ? (
          <p className={f.error} role="alert">
            {geoError}
          </p>
        ) : search.isPending ? (
          <p className={f.hint} role="status">
            Cerco i negozi…
          </p>
        ) : search.isError ? (
          <ErrorState error={search.error} onRetry={origin ? () => run(origin) : undefined} />
        ) : result ? (
          <NearbyList
            // Another search starts again from its first shops.
            key={search.submittedAt}
            result={result}
            currentId={currentId}
            contextOf={contextOf}
            onPick={(s) => choose.mutate(s.osmId)}
            picking={choose.isPending ? choose.variables : null}
            onAlternative={(a) => run({ position: a.position, label: a.label })}
          />
        ) : null}
        {choose.isError ? <ErrorState error={choose.error} /> : null}
        {chosen ? (
          <div className={styles.saved} role="status">
            <p>Fatto: {chosen.storeName} è il tuo negozio per le stime.</p>
            <ButtonLink variant="secondary" to={`/negozi/${chosen.id}`}>
              Inserisci i prezzi che vedi
            </ButtonLink>
          </div>
        ) : null}
      </div>
    </section>
  );
}

function NearbyList({
  result,
  currentId,
  contextOf,
  onPick,
  picking,
  onAlternative,
}: {
  result: NearbyResult;
  currentId: string | null;
  contextOf: (s: NearbyStore) => string | null;
  onPick: (s: NearbyStore) => void;
  picking: string | null | undefined;
  onAlternative: (a: NearbyResult["alternatives"][number]) => void;
}) {
  const where = result.origin.label ? `Vicino a ${result.origin.label}` : "Vicino a te";
  const n = result.items.length;
  const [limit, setLimit] = useState(STORES_STEP);
  const shown = result.items.slice(0, limit);
  const rows = useFirstNewRow<HTMLUListElement>(shown.length, "");
  return (
    <>
      <div className={styles.nearbyHead}>
        <h3 className={styles.nearbyTitle}>{where}</h3>
        <p className={f.hint}>
          Entro {result.radiusKm} km · {n === 1 ? "1 negozio" : `${n} negozi`}
          {result.truncated ? ", i più vicini" : ""}
        </p>
        {result.alternatives.length ? (
          <div className={styles.otherPlaces}>
            <p className={f.hint}>Non è il posto giusto?</p>
            {result.alternatives.map((a) => (
              <Button key={a.label} variant="secondary" onClick={() => onAlternative(a)}>
                {a.label}
              </Button>
            ))}
          </div>
        ) : null}
      </div>
      {n === 0 ? (
        <Empty title={`Nessun negozio entro ${result.radiusKm} km`} art="search">
          {result.radiusKm < 5 ? "Prova a cercare più lontano, " : "Prova un altro posto, "}
          oppure aggiungi il negozio a mano qui sotto.
        </Empty>
      ) : (
        <>
          <ul ref={rows.ref} className={styles.storeList} aria-label="Negozi vicini">
            {shown.map((s) => {
              const mine = contextOf(s);
              const inUse = mine !== null && mine === currentId;
              const who = `${s.name}${s.address ? `, ${s.address}` : ""}`;
              return (
                <li key={s.osmId} tabIndex={-1} className={styles.store} data-current={inUse || undefined}>
                  <div className={styles.storeText}>
                    <p className={styles.nearbyName}>{s.name}</p>
                    <p className={f.hint}>{storeLine(s)}</p>
                  </div>
                  <div className={styles.nearbyEnd}>
                    <data className={`num ${styles.distance}`} value={s.distanceMeters}>
                      {distanceLabel(s.distanceMeters)}
                    </data>
                    {inUse ? (
                      <Badge tone="success">In uso</Badge>
                    ) : (
                      <Button variant="secondary" onClick={() => onPick(s)} disabled={!!picking} aria-label={`Usa ${who} per le stime`}>
                        {picking === s.osmId ? "Un attimo…" : "Usa questo"}
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          <More
            shown={shown.length}
            total={n}
            what="negozi vicini"
            onMore={() => {
              rows.mark();
              setLimit((l) => l + STORES_STEP);
            }}
          />
        </>
      )}
      <p className={f.notice}>
        {NEARBY_PRICES_NOTE} Negozi da{" "}
        <a href={result.attribution.url} target="_blank" rel="noreferrer">
          {result.attribution.text}
        </a>{" "}
        (licenza {result.attribution.licence}), dati letti il {observedLabel(result.dataFetchedAt, "date")}.
      </p>
    </>
  );
}
