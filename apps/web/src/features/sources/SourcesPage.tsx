import { useQuery } from "@tanstack/react-query";
import { attributionFor, OSM_ATTRIBUTION, type RecipeSource, type SourceStatus } from "@boh/contracts";
import { Badge, Card, PageHeader, Reading } from "../../components/ui/Page.tsx";
import { ErrorState, Loading } from "../../components/ui/Status.tsx";
import { sourcesQuery } from "../../lib/queries.ts";
import { PriceCredit } from "../pricing/PriceCredit.tsx";
import f from "../forms.module.css";

const STATUS: Record<SourceStatus, { label: string; tone: "success" | "warning" | "muted" }> = {
  enabled: { label: "Attiva", tone: "success" },
  evaluating: { label: "In verifica", tone: "warning" },
  degraded: { label: "Con problemi", tone: "warning" },
  disabled: { label: "Disattivata", tone: "muted" },
};

const PERMISSIONS: [keyof RecipeSource["permissions"], string][] = [
  ["fetchAllowed", "Importazione automatica"],
  ["storePrivateAllowed", "Salvataggio privato"],
  ["publishInstructionsAllowed", "Procedimento visibile a tutti"],
  ["publishImagesAllowed", "Foto"],
];

/** Provenance is part of the product: where recipes and prices come from, and their limits (spec §4.4 /fonti). */
export function SourcesPage() {
  const registry = useQuery(sourcesQuery);
  return (
    <Reading>
      <PageHeader
        title="Boh, fonti e limiti dei prezzi"
        lead="Da dove vengono ricette e prezzi, cosa possiamo farci e cosa no. Un prezzo è sempre legato a un negozio, a un canale e a una data."
      />
      {registry.isPending ? (
        <Loading />
      ) : registry.isError ? (
        <ErrorState error={registry.error} onRetry={() => void registry.refetch()} />
      ) : (
        <>
          <h2>Ricette</h2>
          <ul className={f.list}>
            {registry.data.recipeSources.map((s) => (
              <Card as="li" key={s.id}>
                <div className={f.row}>
                  <p className={f.rowTitle}>{s.name}</p>
                  <Badge tone={STATUS[s.status].tone}>{STATUS[s.status].label}</Badge>
                </div>
                <p className={f.hint}>
                  {PERMISSIONS.map(([k, label]) => `${label}: ${s.permissions[k] ? "sì" : "no"}`).join(" · ")}
                </p>
              </Card>
            ))}
          </ul>
          <h2 className={f.sectionTitle}>Prezzi</h2>
          <ul className={f.list}>
            {registry.data.priceProviders.map((p) => (
              <Card as="li" key={p.id}>
                <div className={f.row}>
                  <p className={f.rowTitle}>{p.name}</p>
                  <div className={f.actions}>
                    {p.isDemo ? <Badge tone="demo">Demo</Badge> : null}
                    <Badge tone={STATUS[p.status].tone}>{STATUS[p.status].label}</Badge>
                  </div>
                </div>
                {p.notes ? <p className={f.hint}>{p.notes}</p> : null}
                {attributionFor(p.key) ? (
                  <p className={f.hint}>
                    <PriceCredit attribution={attributionFor(p.key)} prefix="Dati di " />
                    {": li mostriamo sempre con fonte e data. "}
                    {p.lastSuccessAt
                      ? `Ultimo aggiornamento riuscito: ${new Date(p.lastSuccessAt).toLocaleDateString("it-IT")}.`
                      : "Nessun aggiornamento automatico finora."}
                  </p>
                ) : null}
              </Card>
            ))}
          </ul>
          <h2 className={f.sectionTitle}>Negozi vicini</h2>
          <ul className={f.list}>
            <Card as="li">
              <div className={f.row}>
                <p className={f.rowTitle}>OpenStreetMap</p>
              </div>
              <p className={f.hint}>
                I supermercati e gli alimentari vicini a te (Overpass) e i posti che scrivi (Nominatim): solo nome e indirizzo dei
                negozi, mai prezzi. Teniamo le risposte per qualche giorno, così non chiediamo due volte la stessa zona.
                Dati{" "}
                <a href={OSM_ATTRIBUTION.url} target="_blank" rel="noreferrer">
                  {OSM_ATTRIBUTION.text}
                </a>
                , licenza {OSM_ATTRIBUTION.licence}.
              </p>
            </Card>
          </ul>
          <p className={f.notice}>
            Non promettiamo i prezzi di tutti i supermercati italiani: mostriamo solo quelli delle fonti attive qui sopra, con la
            data in cui sono stati visti.
          </p>
        </>
      )}
    </Reading>
  );
}
