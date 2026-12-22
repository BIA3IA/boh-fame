import type { HouseSummary, PantrySummary } from "@boh/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useId, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { Button } from "../../components/ui/Button.tsx";
import { Choice } from "../../components/ui/Segmented.tsx";
import { ErrorState } from "../../components/ui/Status.tsx";
import { api, ApiError, newIdempotencyKey } from "../../lib/api.ts";
import { usePreference } from "../../lib/preferences.ts";
import { ensureGuestSession, queryKeys } from "../../lib/queries.ts";
import f from "../forms.module.css";
import { houseKeys, houseLabel, useAllPantries } from "../houses/data.ts";
import type { Arrival } from "./PantryTop.tsx";
import styles from "./pantry.module.css";

/** Not the id of a house: ids are UUIDs. */
const ME = "me";

/**
 * A new pantry, which then opens. `houses`: whose it may be, one's own unless one says otherwise.
 * `houseId`: a pantry of that house, which every member sees and changes (condivisione.md §6.1).
 * `replace`: the page it is made from is only there to make it, and «Indietro» skips it.
 */
export function NewPantryForm({
  start = "",
  houses = [],
  houseId = null,
  replace = false,
  onCancel,
}: {
  /** The name already written. */
  start?: string;
  houses?: readonly HouseSummary[];
  houseId?: string | null;
  replace?: boolean;
  onCancel?: () => void;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const all = useAllPantries();
  const [activeId, setActiveId] = usePreference("pantryId");
  const [name, setName] = useState(start);
  const [owner, setOwner] = useState(houseId ?? ME);
  const inputId = useId();
  const errorId = useId();
  // One key per user intent: a retry after a network error does not create a duplicate.
  const intentKey = useRef(newIdempotencyKey());

  const create = useMutation({
    mutationFn: async (vars: { name: string; owner: string }) => {
      await ensureGuestSession();
      return api<PantrySummary>(vars.owner === ME ? "/pantries" : `/houses/${vars.owner}/pantries`, {
        method: "POST",
        body: { name: vars.name },
        idempotencyKey: intentKey.current,
      });
    },
    onSuccess: (created, vars) => {
      intentKey.current = newIdempotencyKey();
      const list = vars.owner === ME ? queryKeys.pantries : houseKeys.pantries(vars.owner);
      // At once in the list too, so its page opens with it among the others.
      qc.setQueryData<PantrySummary[]>(list, (cur) => cur && [...cur.filter((p) => p.id !== created.id), created]);
      void qc.invalidateQueries({ queryKey: list, exact: true });
      void qc.invalidateQueries({ queryKey: queryKeys.me });
      // The first one is the one the shopping uses. The saved id is per browser: it can belong to
      // a deleted pantry or to someone signed out. Checked against every pantry, one's own and the
      // houses': a new one never quietly replaces the one in use.
      if (all.ready && !all.error && !all.items.some((x) => x.id === activeId)) setActiveId(created.id);
      void navigate(`/dispense/${created.id}`, { replace, state: { arrived: true } satisfies Arrival });
    },
  });
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim() && !create.isPending) create.mutate({ name: name.trim(), owner });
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
          placeholder="Es. Cantina"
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
      {houseId === null && houses.length > 0 ? (
        <Choice
          label="Di chi è"
          value={owner}
          onChange={(v) => {
            setOwner(v);
            // Another owner is another pantry, not a second try at the same one.
            intentKey.current = newIdempotencyKey();
          }}
          options={[{ value: ME, label: "Mia" }, ...houses.map((h) => ({ value: h.id, label: houseLabel(h.name) }))]}
          className={styles.newPantryOwner}
        />
      ) : null}
      <div className={styles.newPantryButtons}>
        <Button type="submit" disabled={!name.trim() || create.isPending}>
          {create.isPending ? "Salvo…" : "Crea la dispensa"}
        </Button>
        {onCancel ? (
          <Button variant="secondary" onClick={onCancel} disabled={create.isPending}>
            Annulla
          </Button>
        ) : null}
      </div>
      {create.isError && !fieldError ? <ErrorState error={create.error} /> : null}
    </form>
  );
}
