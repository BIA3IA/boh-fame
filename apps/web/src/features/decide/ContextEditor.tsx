import type { BudgetMode } from "@boh/contracts";
import { useId, useState } from "react";
import { Link } from "react-router";
import { Plus } from "lucide-react";
import { Icon } from "../../components/ui/Icon.tsx";
import { Chip, Stepper } from "../../components/ui/Controls.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { useSearchContext } from "../../lib/context.ts";
import f from "../forms.module.css";
import { euro, parseEuroToCents } from "../pricing/format.ts";
import { contextName } from "../pricing/labels.ts";
import { formatMinutes } from "../recipes/format.ts";
import { SignInHint } from "../account/AccountGate.tsx";
import { useAccess } from "../account/account.ts";
import { useResolvedPlaces } from "./resolved.ts";
import styles from "./decide.module.css";

const TIMES = [15, 30, 45, 60, 90] as const;
const EXTRAS = [0, 1, 2, 3, 5] as const;
const BUDGET_MODES = [
  { value: "total", label: "in tutto" },
  { value: "per_person", label: "a persona" },
];

const people = (n: number) => (n === 1 ? "persona" : "persone");

/** One line that says what the proposals are based on (spec §4.2). */
export function ContextSummary() {
  const [ctx] = useSearchContext();
  const places = useResolvedPlaces();
  const access = useAccess();
  // What's missing and can be set elsewhere is a chip that goes there, not a dead label.
  const items: { text: string; to?: string }[] = [
    { text: `${ctx.people} ${people(ctx.people)}` },
    { text: ctx.maxMinutes ? `entro ${formatMinutes(ctx.maxMinutes)}` : "tempo libero" },
    places.pantryName
      ? { text: `dispensa «${places.pantryName}»` }
      : access === "account" && places.ready
        ? { text: places.pantries.length > 0 ? "Scegli la dispensa" : "Aggiungi la dispensa", to: "/dispense" }
        : { text: "senza dispensa" },
    places.storeName ? { text: `prezzi di ${places.storeName}` } : places.ready ? { text: "Scegli un negozio", to: "/negozi" } : { text: "nessun negozio" },
    ...(ctx.budget ? [{ text: `${euro(ctx.budget.cents)}${ctx.budget.mode === "per_person" ? " a persona" : " in tutto"}` }] : []),
    ...(ctx.maxExtras !== null ? [{ text: ctx.maxExtras === 0 ? "niente da comprare" : `max ${ctx.maxExtras} da comprare` }] : []),
  ];
  return (
    <ul className={styles.summary} aria-label="Contesto della ricerca">
      {items.map((t) => (
        <li key={t.text}>
          {t.to ? (
            <Link to={t.to} className={styles.summaryAdd}>
              <Icon as={Plus} size={16} />
              {t.text}
            </Link>
          ) : (
            t.text
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * Context of "Scopri": nothing is mandatory (spec §4.2). People, time, budget
 * and extras stay in this browser; pantry and store are the usual preferences.
 */
export function ContextEditor() {
  const [ctx, update] = useSearchContext();
  const places = useResolvedPlaces();
  const access = useAccess();
  const [budgetText, setBudgetText] = useState(ctx.budget ? (ctx.budget.cents / 100).toFixed(2).replace(".", ",").replace(",00", "") : "");
  const ids = { budget: useId(), time: useId(), extras: useId() };
  const budgetInvalid = budgetText.trim() !== "" && parseEuroToCents(budgetText) === null;

  const setBudget = (text: string, mode: BudgetMode) => {
    setBudgetText(text);
    if (!text.trim()) return update({ budget: null });
    const cents = parseEuroToCents(text);
    if (cents !== null && cents > 0) update({ budget: { cents, mode } });
  };

  return (
    <div className={styles.editor}>
      <Stepper label="Quante persone?" value={ctx.people} min={1} max={20} onChange={(v) => update({ people: v })} unit={people} />

      <fieldset className={styles.group}>
        <legend className={f.label} id={ids.time}>
          Quanto tempo hai?
        </legend>
        <div className={styles.chips}>
          {TIMES.map((t) => (
            <Chip key={t} pressed={ctx.maxMinutes === t} onClick={() => update({ maxMinutes: ctx.maxMinutes === t ? null : t })}>
              {t < 60 ? `${t} min` : formatMinutes(t)}
            </Chip>
          ))}
          <Chip pressed={ctx.maxMinutes === null} onClick={() => update({ maxMinutes: null })}>
            Non importa
          </Chip>
        </div>
      </fieldset>

      <div className={styles.places}>
        {/* Pantries need an account; guests get proposals as if everything had to be bought. */}
        {access === "account" ? (
          <Select
            label="Dispensa"
            value={places.pantryId ?? ""}
            onChange={(v) => places.setPantryId(v || null)}
            options={[{ value: "", label: "Nessuna" }, ...places.pantries.map((p) => ({ value: p.id, label: p.name }))]}
          >
            {places.ready && places.pantries.length === 0 ? (
              <p className={f.hint}>
                <Link to="/dispense">Crea una dispensa</Link> per partire da quello che hai.
              </p>
            ) : null}
          </Select>
        ) : access === "visitor" ? (
          <div className={f.field}>
            <span className={f.label}>Dispensa</span>
            <SignInHint>Per partire da quello che hai già in casa serve un account.</SignInHint>
          </div>
        ) : null}
        <Select
          label="Negozio"
          value={places.salesContextId ?? ""}
          onChange={(v) => places.setContextId(v || null)}
          options={[
            { value: "", label: "Nessuno: niente costi" },
            ...places.contexts.map((c) => ({
              value: c.id,
              label: `${contextName(c)}${c.city ? ` · ${c.city}` : ""}${c.dataMode === "demo" ? " (demo)" : ""}`,
            })),
          ]}
        />
      </div>

      <fieldset className={styles.group}>
        <legend className={f.label} id={ids.extras}>
          Quanti ingredienti sei disposto a comprare?
        </legend>
        <div className={styles.chips}>
          {EXTRAS.map((n) => (
            <Chip key={n} pressed={ctx.maxExtras === n} onClick={() => update({ maxExtras: ctx.maxExtras === n ? null : n })}>
              {n === 0 ? "Nessuno" : `Max ${n}`}
            </Chip>
          ))}
          <Chip pressed={ctx.maxExtras === null} onClick={() => update({ maxExtras: null })}>
            Quanti servono
          </Chip>
        </div>
        {ctx.maxExtras !== null && !places.pantryId ? (
          <p className={f.hint}>
            {access === "account"
              ? "Senza dispensa ogni ingrediente è da comprare: scegli una dispensa perché il limite abbia senso."
              : "Senza dispensa ogni ingrediente è da comprare: il limite conta tutti gli ingredienti della ricetta."}
          </p>
        ) : null}
      </fieldset>

      <div className={styles.places}>
        <div className={f.field}>
          <label htmlFor={ids.budget} className={f.label}>
            Budget (€)
          </label>
          <input
            id={ids.budget}
            className={f.input}
            inputMode="decimal"
            placeholder="Nessun limite"
            value={budgetText}
            aria-invalid={budgetInvalid}
            aria-describedby={budgetInvalid ? `${ids.budget}-err` : undefined}
            onChange={(e) => setBudget(e.target.value, ctx.budget?.mode ?? "total")}
          />
          {budgetInvalid ? (
            <p id={`${ids.budget}-err`} className={f.error}>
              Scrivi una cifra in euro, ad esempio 12,50.
            </p>
          ) : null}
        </div>
        <Select
          label="Il budget è"
          value={ctx.budget?.mode ?? "total"}
          disabled={!ctx.budget}
          onChange={(v) => ctx.budget && update({ budget: { ...ctx.budget, mode: v as BudgetMode } })}
          options={BUDGET_MODES}
        />
      </div>
      {ctx.budget && !places.salesContextId ? (
        <p className={f.hint} role="status">
          Per controllare il budget serve un negozio: senza, ti proponiamo ricette ma non possiamo dire quanto costano.
        </p>
      ) : null}

      <label className={styles.check}>
        <input type="checkbox" checked={ctx.avoidRecent} onChange={(e) => update({ avoidRecent: e.target.checked })} />
        <span>Evita quelle cucinate di recente</span>
      </label>
    </div>
  );
}
