import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { SalesContext } from "@boh/contracts";
import { useEffect, useId, useState } from "react";
import { useSearchParams } from "react-router";
import { Badge, Card, PageHeader } from "../../components/ui/Page.tsx";
import { Empty, ErrorState, Loading } from "../../components/ui/Status.tsx";
import { salesContextsQuery } from "../../lib/queries.ts";
import f from "../forms.module.css";

const CHANNEL: Record<SalesContext["channel"], string> = { physical: "Negozio fisico", online: "Catalogo online per questa area" };
const FULFILLMENT: Record<NonNullable<SalesContext["fulfillment"]>, string> = { in_store: "In negozio", pickup: "Ritiro", delivery: "Consegna" };

/** Text search is public and shareable, so it lives in the URL (spec §18.4). */
function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function StoresPage() {
  const [params, setParams] = useSearchParams();
  const [text, setText] = useState(params.get("q") ?? "");
  const q = useDebounced(text.trim(), 300);
  const inputId = useId();
  useEffect(() => {
    setParams(q ? { q } : {}, { replace: true });
  }, [q, setParams]);
  const contexts = useQuery({ ...salesContextsQuery(q), placeholderData: keepPreviousData });

  return (
    <>
      <PageHeader
        title="Negozio e prezzi"
        lead="Scegli dove fai la spesa: i costi delle ricette si calcolano sui prezzi disponibili per quel negozio e canale."
      />
      <div className={f.form} role="search">
        <div className={f.field}>
          <label htmlFor={inputId} className={f.label}>
            Comune, CAP o nome del negozio
          </label>
          <input id={inputId} className={f.input} type="search" value={text} onChange={(e) => setText(e.target.value)} maxLength={80} />
        </div>
      </div>
      {contexts.isPending ? (
        <Loading />
      ) : contexts.isError ? (
        <ErrorState error={contexts.error} onRetry={() => void contexts.refetch()} />
      ) : contexts.data.items.length === 0 ? (
        <Empty title={q ? "Nessun negozio trovato" : "Nessun negozio supportato per ora"}>
          I prezzi reali arrivano con la prima fonte verificata (Milano e San Giorgio sono le prime zone da provare). Con la
          milestone M3 potrai aggiungere un tuo negozio e inserire i prezzi a mano.
        </Empty>
      ) : (
        <ul className={f.list} aria-label="Negozi" aria-busy={contexts.isFetching}>
          {contexts.data.items.map((ctx) => (
            <Card as="li" key={ctx.id}>
              <div className={f.row}>
                <div>
                  <p className={f.rowTitle}>{ctx.storeName ?? ctx.area}</p>
                  <p className={f.hint}>
                    {[ctx.retailerName, ctx.city, ctx.postalCode].filter(Boolean).join(" · ")}
                    {" · "}
                    {CHANNEL[ctx.channel]}
                    {ctx.fulfillment ? ` · ${FULFILLMENT[ctx.fulfillment]}` : ""}
                  </p>
                </div>
                <div className={f.actions}>
                  {ctx.dataMode === "demo" ? <Badge tone="demo">Demo</Badge> : null}
                  {ctx.scope === "private" ? <Badge>Aggiunto da te</Badge> : null}
                  <Badge>Nessun prezzo disponibile</Badge>
                </div>
              </div>
            </Card>
          ))}
        </ul>
      )}
    </>
  );
}
