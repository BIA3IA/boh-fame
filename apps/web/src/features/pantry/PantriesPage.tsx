import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { PantrySummary } from "@boh/contracts";
import { type FormEvent, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { Button } from "../../components/ui/Button.tsx";
import { Badge, PageHeader } from "../../components/ui/Page.tsx";
import { Empty, ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError, newIdempotencyKey } from "../../lib/api.ts";
import { ensureGuestSession, pantriesQuery, queryKeys } from "../../lib/queries.ts";
import { usePreference } from "../../lib/preferences.ts";
import f from "../forms.module.css";
import styles from "./pantry.module.css";
import { AccountOnly, GATES } from "../account/AccountGate.tsx";

export const GUEST_NOTICE =
  "Sei ospite: cerchi ricette, vedi i costi nei negozi pubblici e giochi nei gruppi da questo browser. Dispense, liste, preferiti e ricette tue servono un account.";

function PantriesPageContent() {
  const qc = useQueryClient();
  const pantries = useQuery(pantriesQuery);
  const [activeId] = usePreference("pantryId");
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

      {pantries.isPending ? (
        <Loading />
      ) : pantries.isError ? (
        <ErrorState error={pantries.error} onRetry={() => void pantries.refetch()} />
      ) : pantries.data.length === 0 ? (
        <Empty title="Nessuna dispensa per ora">Creane una per dire a Boh, fame. cosa hai già in casa.</Empty>
      ) : (
        <ul className={styles.pantryList} aria-label="Dispense">
          {pantries.data.map((p) => (
            <li key={p.id} className={styles.pantryRow}>
              <span className={styles.pantryIcon} aria-hidden="true">
                🫙
              </span>
              <span className={styles.pantryText}>
                <Link to={`/dispense/${p.id}`} className={styles.pantryLink}>
                  {p.name}
                </Link>
                {p.id === activeId ? <Badge tone="success">In uso per le stime</Badge> : null}
              </span>
              <span className={styles.chevron} aria-hidden="true">
                ›
              </span>
            </li>
          ))}
        </ul>
      )}
      <form className={`${f.form} ${styles.newPantry}`} onSubmit={onSubmit} noValidate aria-labelledby="new-pantry-title">
        <h2 id="new-pantry-title" className={styles.newPantryTitle}>
          {pantries.data?.length ? "Aggiungi una dispensa" : "Crea la prima dispensa"}
        </h2>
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

      <p className={f.notice}>Le dispense sono legate al tuo account: le ritrovi su ogni dispositivo in cui accedi.</p>
    </>
  );
}

/** Needs an account (docs/decisions.md, «Cosa serve l'account»); guests see the sign-in panel. */
export function PantriesPage() {
  return (
    <AccountOnly title="Le tue dispense" gate={GATES.pantries}>
      <PantriesPageContent />
    </AccountOnly>
  );
}
