import type { BudgetMode, SalesContext } from "@boh/contracts";
import { useId } from "react";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { Segmented } from "../../components/ui/Segmented.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { Window, WindowActions } from "../../components/ui/Window.tsx";
import { SignInHint } from "../account/AccountGate.tsx";
import { useAccess } from "../account/account.ts";
import f from "../forms.module.css";
import styles from "./cost.module.css";
import { contextName, ONLY_STORE_HINT } from "./labels.ts";
import { LoyaltyCheck } from "./LoyaltyCheck.tsx";

export interface StoreField {
  stores: readonly SalesContext[] | undefined;
  /** Stores could not be read and there are none to show. */
  storesFailed: boolean;
  value: string;
  onChange: (id: string) => void;
  /** The only store with prices, used until one is chosen. */
  suggested: boolean;
}

/** «Negozio», with the hint when it was not chosen, and the way to a store when there is none. */
export function StorePicker({ stores, storesFailed, value, onChange, suggested }: StoreField) {
  const access = useAccess();
  const known = !!stores?.some((c) => c.id === value);
  return (
    <>
      <Select
        label="Negozio"
        value={known ? value : ""}
        // "" stays saved: «none» is a choice too.
        onChange={onChange}
        options={[
          { value: "", label: "Scegli un negozio…" },
          ...(stores ?? []).map((c) => ({
            value: c.id,
            label: `${contextName(c)}${c.city ? ` · ${c.city}` : ""}${c.dataMode === "demo" ? " (demo)" : ""}`,
          })),
        ]}
      >
        {suggested ? <p className={f.hint}>{ONLY_STORE_HINT}</p> : null}
      </Select>
      {known ? null : access === "account" ? (
        <ButtonLink to="/negozi#vicini" variant="secondary" className="fill-narrow">
          Trova un negozio vicino
        </ButtonLink>
      ) : access === "visitor" ? (
        <SignInHint>I prezzi delle catene, letti dai loro siti, si vedono solo con un account.</SignInHint>
      ) : !storesFailed && stores && stores.length === 0 ? (
        <ButtonLink to="/negozi" variant="secondary" className="fill-narrow">
          Aggiungi un negozio
        </ButtonLink>
      ) : null}
    </>
  );
}

export interface Budget {
  text: string;
  mode: BudgetMode;
  setText: (text: string) => void;
  setMode: (mode: BudgetMode) => void;
  invalid: boolean;
}

/**
 * Everything the amount depends on, behind «Cambia», in the window of «In calendario» (docs/design.md,
 * «La finestra»): store, pantry, loyalty card and budget. Every change counts at once: «Fatto» only closes.
 */
export function CostSettings({
  store,
  current,
  pantry,
  budget,
  onClose,
}: {
  store: StoreField;
  current: SalesContext | null;
  pantry: { value: string; options: Array<{ value: string; label: string }>; onChange: (id: string | null) => void };
  budget: Budget;
  onClose: () => void;
}) {
  const access = useAccess();
  const ids = { budget: useId(), mode: useId() };
  return (
    <Window title="Negozio, dispensa e budget" onClose={onClose}>
      <div className={styles.settings}>
        <StorePicker {...store} />
        {access === "account" ? (
          <Select label="Dispensa" value={pantry.value} onChange={(v) => pantry.onChange(v || null)} options={[{ value: "", label: "Nessuna: compro tutto" }, ...pantry.options]} />
        ) : access === "visitor" ? (
          <SignInHint>Senza account il costo conta tutto da comprare: per togliere quello che hai in dispensa serve un account.</SignInHint>
        ) : null}
        <LoyaltyCheck store={current} />
        <div className={styles.budget}>
          <div className={f.field}>
            <label htmlFor={ids.budget} className={f.label}>
              Budget (€)
            </label>
            <input
              id={ids.budget}
              className={f.input}
              inputMode="decimal"
              value={budget.text}
              placeholder="nessuno"
              aria-invalid={budget.invalid}
              onChange={(e) => budget.setText(e.target.value)}
            />
            {budget.invalid ? <p className={f.error}>Scrivi una cifra in euro, ad esempio 12,50.</p> : null}
          </div>
          <div className={f.field}>
            <span className={f.label} aria-hidden="true">
              Il budget è
            </span>
            <Segmented<BudgetMode>
              label="Il budget è"
              name={ids.mode}
              fill
              value={budget.mode}
              onChange={budget.setMode}
              options={[
                { value: "total", label: "in totale" },
                { value: "per_person", label: "a persona" },
              ]}
            />
          </div>
        </div>
      </div>
      <WindowActions>
        <Button variant="secondary" onClick={onClose}>
          Fatto
        </Button>
      </WindowActions>
    </Window>
  );
}
