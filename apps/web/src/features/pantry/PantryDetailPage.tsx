import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { PantrySummary } from "@boh/contracts";
import { type FormEvent, useEffect, useId, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { PageHeader } from "../../components/ui/Page.tsx";
import { Empty, ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { queryKeys } from "../../lib/queries.ts";
import f from "../forms.module.css";

export function PantryDetailPage() {
  const { pantryId = "" } = useParams();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const nameId = useId();
  const pantry = useQuery({
    queryKey: queryKeys.pantry(pantryId),
    queryFn: ({ signal }) => api<PantrySummary>(`/pantries/${encodeURIComponent(pantryId)}`, { signal }),
    retry: (count, err) => !(err instanceof ApiError && (err.status === 404 || err.status === 401)) && count < 2,
  });
  const [name, setName] = useState("");
  useEffect(() => {
    if (pantry.data) setName(pantry.data.name);
  }, [pantry.data]);

  const rename = useMutation({
    mutationFn: (vars: { name: string; expectedVersion: number }) =>
      api<PantrySummary>(`/pantries/${pantryId}`, { method: "PATCH", body: vars }),
    onSuccess: (data) => {
      qc.setQueryData(queryKeys.pantry(pantryId), data);
      void qc.invalidateQueries({ queryKey: queryKeys.pantries });
    },
  });
  const remove = useMutation({
    mutationFn: () => api<void>(`/pantries/${pantryId}`, { method: "DELETE" }),
    onSuccess: async () => {
      qc.removeQueries({ queryKey: queryKeys.pantry(pantryId) });
      await qc.invalidateQueries({ queryKey: queryKeys.pantries });
      void navigate("/dispense");
    },
  });

  if (pantry.isPending) return <Loading />;
  if (pantry.isError) {
    if (pantry.error instanceof ApiError && (pantry.error.status === 404 || pantry.error.status === 401)) {
      return (
        <>
          <PageHeader title="Dispensa non trovata" lead="Non esiste, è stata eliminata oppure appartiene a un altro browser." />
          <ButtonLink to="/dispense">Le tue dispense</ButtonLink>
        </>
      );
    }
    return <ErrorState error={pantry.error} onRetry={() => void pantry.refetch()} />;
  }

  const conflict = rename.error instanceof ApiError && rename.error.code === "VERSION_CONFLICT";
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim() && name.trim() !== pantry.data.name) rename.mutate({ name: name.trim(), expectedVersion: pantry.data.version });
  };

  return (
    <>
      <PageHeader title={pantry.data.name} lead="Gestisci nome e ingredienti di questa dispensa." />
      <form className={f.form} onSubmit={onSubmit}>
        <div className={f.field}>
          <label htmlFor={nameId} className={f.label}>
            Nome
          </label>
          <input id={nameId} className={f.input} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        </div>
        <Button type="submit" variant="secondary" disabled={rename.isPending}>
          Rinomina
        </Button>
      </form>
      {conflict ? (
        <div role="alert">
          <p className={f.error}>La dispensa è stata modificata da un'altra scheda. Ricarica i dati e riprova.</p>
          <Button variant="secondary" onClick={() => void pantry.refetch().then(() => rename.reset())}>
            Ricarica
          </Button>
        </div>
      ) : rename.isError ? (
        <ErrorState error={rename.error} />
      ) : null}

      <h2>Ingredienti</h2>
      <Empty title="Gli ingredienti arrivano presto">
        Quantità, “ce l'ho ma non so quanto” e scadenze arrivano con la milestone M3 (dispense e prezzi).
      </Empty>

      <h2 className="visually-hidden">Azioni</h2>
      <p className={f.notice}>
        <Button
          variant="danger"
          disabled={remove.isPending}
          onClick={() => {
            if (window.confirm(`Eliminare la dispensa “${pantry.data.name}”? Non si può annullare.`)) remove.mutate();
          }}
        >
          Elimina dispensa
        </Button>
      </p>
      {remove.isError ? <ErrorState error={remove.error} /> : null}
    </>
  );
}
