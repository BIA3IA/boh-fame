import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { PantrySummary } from "@boh/contracts";
import { type FormEvent, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { Button } from "../../components/ui/Button.tsx";
import { Card, PageHeader } from "../../components/ui/Page.tsx";
import { Empty, ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError, newIdempotencyKey } from "../../lib/api.ts";
import { ensureGuestSession, pantriesQuery, queryKeys } from "../../lib/queries.ts";
import f from "../forms.module.css";

export const GUEST_NOTICE =
  "I tuoi dati sono salvati sul servizio e accessibili da questo browser. Se cancelli i cookie, potresti perdere l'accesso.";

export function PantriesPage() {
  const qc = useQueryClient();
  const pantries = useQuery(pantriesQuery);
  const [name, setName] = useState("");
  const inputId = useId();
  const errorId = useId();
  // One key per user intent: a retry after a network error does not create a duplicate.
  const intentKey = useRef(newIdempotencyKey());

  const create = useMutation({
    mutationFn: async (pantryName: string) => {
      await ensureGuestSession();
      return api<PantrySummary>("/pantries", { method: "POST", body: { name: pantryName }, idempotencyKey: intentKey.current });
    },
    onSuccess: () => {
      setName("");
      intentKey.current = newIdempotencyKey();
      void qc.invalidateQueries({ queryKey: queryKeys.pantries });
      void qc.invalidateQueries({ queryKey: queryKeys.me });
    },
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim()) create.mutate(name.trim());
  };

  const fieldError = create.error instanceof ApiError ? create.error.fieldErrors.name?.[0] : undefined;

  return (
    <>
      <PageHeader
        title="Le tue dispense"
        lead="Una per ogni posto dove cucini: casa, da un amico, la casa in montagna. Nella ricerca ne usi una alla volta."
      />
      <form className={f.form} onSubmit={onSubmit} noValidate>
        <div className={f.field}>
          <label htmlFor={inputId} className={f.label}>
            Nome della dispensa
          </label>
          <input
            id={inputId}
            className={f.input}
            value={name}
            maxLength={80}
            placeholder="Es. Casa"
            onChange={(e) => setName(e.target.value)}
            aria-invalid={fieldError ? true : undefined}
            aria-describedby={fieldError ? errorId : undefined}
            autoComplete="off"
          />
          {fieldError ? (
            <p id={errorId} className={f.error}>
              {fieldError}
            </p>
          ) : null}
        </div>
        <Button type="submit" disabled={!name.trim() || create.isPending}>
          {create.isPending ? "Salvo…" : "Crea dispensa"}
        </Button>
      </form>
      {create.isError && !fieldError ? <ErrorState error={create.error} /> : null}

      {pantries.isPending ? (
        <Loading />
      ) : pantries.isError ? (
        <ErrorState error={pantries.error} onRetry={() => void pantries.refetch()} />
      ) : pantries.data.length === 0 ? (
        <Empty title="Nessuna dispensa per ora">Creane una per dire a Boh, fame. cosa hai già in casa.</Empty>
      ) : (
        <ul className={f.list} aria-label="Dispense">
          {pantries.data.map((p) => (
            <Card as="li" key={p.id}>
              <div className={f.row}>
                <Link to={`/dispense/${p.id}`} className={f.rowTitle}>
                  {p.name}
                </Link>
              </div>
            </Card>
          ))}
        </ul>
      )}
      <p className={f.notice}>{GUEST_NOTICE}</p>
    </>
  );
}
