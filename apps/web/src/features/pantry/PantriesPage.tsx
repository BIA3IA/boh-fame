import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { PantrySummary } from "@boh/contracts";
import { type FormEvent, useId, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { Plus, Refrigerator } from "lucide-react";
import { Icon } from "../../components/ui/Icon.tsx";
import { Button } from "../../components/ui/Button.tsx";
import { Badge, PageHeader } from "../../components/ui/Page.tsx";
import { Empty, ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError, newIdempotencyKey } from "../../lib/api.ts";
import { ensureGuestSession, pantriesQuery, queryKeys } from "../../lib/queries.ts";
import { usePreference } from "../../lib/preferences.ts";
import f from "../forms.module.css";
import styles from "./pantry.module.css";
import { AccountOnly, GATES } from "../account/AccountGate.tsx";
import { houseKeys, housePantriesQuery, useAllPantries, useScope } from "../houses/data.ts";
import { ScopePicker } from "../houses/ScopePicker.tsx";

export const GUEST_NOTICE =
  "Sei ospite: cerchi ricette, vedi i costi nei negozi pubblici e giochi nei gruppi da questo browser. Dispense, liste, preferiti e ricette tue servono un account.";

/** `houseId`: a pantry of that house, which every member sees and changes (§6.1). */
function NewPantryForm({ first, houseId = null, onCreated }: { first: boolean; houseId?: string | null; onCreated: (p: PantrySummary) => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState(first ? "Casa" : "");
  const inputId = useId();
  const errorId = useId();
  // One key per user intent: a retry after a network error does not create a duplicate.
  const intentKey = useRef(newIdempotencyKey());

  const create = useMutation({
    mutationFn: async (pantryName: string) => {
      await ensureGuestSession();
      return api<PantrySummary>(houseId ? `/houses/${houseId}/pantries` : "/pantries", { method: "POST", body: { name: pantryName }, idempotencyKey: intentKey.current });
    },
    onSuccess: (created) => {
      setName("");
      intentKey.current = newIdempotencyKey();
      void qc.invalidateQueries({ queryKey: houseId ? houseKeys.pantries(houseId) : queryKeys.pantries });
      void qc.invalidateQueries({ queryKey: queryKeys.me });
      onCreated(created);
    },
  });
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim()) create.mutate(name.trim());
  };
  const fieldError = create.error instanceof ApiError ? create.error.fieldErrors.name?.[0] : undefined;

  return (
    <form className={styles.newPantry} onSubmit={onSubmit} noValidate>
      <div className={f.field}>
        <label htmlFor={inputId} className={f.label}>
          Nome della dispensa
        </label>
        <input
          id={inputId}
          className={f.input}
          value={name}
          maxLength={80}
          placeholder="Es. Casa al mare"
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
        {create.isPending ? "Salvo…" : first ? "Crea la dispensa" : "Aggiungi"}
      </Button>
      {create.isError && !fieldError ? <ErrorState error={create.error} /> : null}
    </form>
  );
}

function PantriesPageContent() {
  const { scope, houses, setScope, ready } = useScope();
  const house = scope.kind === "house" ? scope.house : null;
  const mine = useQuery({ ...pantriesQuery, enabled: ready && !house });
  const ofHouse = useQuery({ ...housePantriesQuery(house?.id ?? ""), enabled: house !== null });
  const pantries = house ? ofHouse : mine;
  const [activeId, setActiveId] = usePreference("pantryId");
  const all = useAllPantries();
  const navigate = useNavigate();
  // A new pantry opens straight away, and the first one is the one the shopping uses.
  const opened = (p: PantrySummary) => {
    // The saved id is per browser: it can belong to a deleted pantry or to someone signed out.
    // Checked against every pantry, one's own and the houses': a new house pantry never quietly
    // replaces the personal one in use.
    if (all.ready && !all.items.some((x) => x.id === activeId)) setActiveId(p.id);
    void navigate(`/dispense/${p.id}`);
  };

  return (
    <>
      <PageHeader title="Boh, dispensa" lead="Quello che hai già in casa: quando ti facciamo la lista della spesa, non te lo facciamo ricomprare." />
      <ScopePicker scope={scope} houses={houses} onChange={setScope} label="Di chi sono le dispense" />

      {!ready || pantries.isPending ? (
        <Loading />
      ) : pantries.isError ? (
        <ErrorState error={pantries.error} onRetry={() => void pantries.refetch()} />
      ) : pantries.data.length === 0 ? (
        house ? (
          <Empty title={`${house.name} non ha ancora una dispensa`} art="pantry">
            <p>Creane una qui, e chi è in casa la vede e la aggiorna. Oppure apri una delle tue e premi «Porta in casa».</p>
            <NewPantryForm key={house.id} first houseId={house.id} onCreated={opened} />
          </Empty>
        ) : (
          <Empty title="Ancora nessuna dispensa" art="pantry">
            <p>Creane una e segna cosa hai: anche solo «ce l'ho», senza quantità.</p>
            <NewPantryForm first onCreated={opened} />
          </Empty>
        )
      ) : (
        <>
          <ul className={styles.pantryList} aria-label="Dispense">
            {pantries.data.map((p) => (
              <li key={p.id} className={styles.pantryRow}>
                <span className={styles.pantryIcon} aria-hidden="true">
                  <Icon as={Refrigerator} size={22} />
                </span>
                <span className={styles.pantryText}>
                  <Link to={`/dispense/${p.id}`} className={styles.pantryLink}>
                    {p.name}
                  </Link>
                  {p.id === activeId ? <Badge tone="success">In uso per la spesa</Badge> : null}
                </span>
                <span className={styles.chevron} aria-hidden="true">
                  ›
                </span>
              </li>
            ))}
          </ul>
          <details className={styles.morePantries}>
            <summary>
              <Icon as={Plus} size={18} /> Cucini anche altrove? Aggiungi un'altra dispensa
            </summary>
            <NewPantryForm key={house?.id ?? "me"} first={false} houseId={house?.id ?? null} onCreated={opened} />
          </details>
        </>
      )}

      <p className={f.notice}>
        {house
          ? `Le dispense di ${house.name} le vedono e le aggiornano tutte le persone della casa. Le tue personali restano solo tue.`
          : "Le dispense sono legate al tuo account: le ritrovi su ogni dispositivo in cui accedi."}
      </p>
    </>
  );
}

/** Needs an account (docs/decisions.md, «Cosa serve l'account»); guests see the sign-in panel. */
export function PantriesPage() {
  return (
    <AccountOnly title="Boh, dispensa" gate={GATES.pantries}>
      <PantriesPageContent />
    </AccountOnly>
  );
}
