import type { BudgetMode } from "@boh/contracts";
import { useId, useState } from "react";
import { Link } from "react-router";
import { Chip, Stepper } from "../../components/ui/Controls.tsx";
import { useSearchContext } from "../../lib/context.ts";
import f from "../forms.module.css";
import { euro, parseEuroToCents } from "../pricing/format.ts";
import { contextName } from "../pricing/labels.ts";
import { formatMinutes } from "../recipes/format.ts";
import { useResolvedPlaces } from "./resolved.ts";
import styles from "./decide.module.css";

const TIMES = [15, 30, 45, 60, 90] as const;
const EXTRAS = [0, 1, 2, 3, 5] as const;

const people = (n: number) => (n === 1 ? "persona" : "persone");

/** One line that says what the proposals are based on (spec §4.2). */
export function ContextSummary() {
  const [ctx] = useSearchContext();
  const places = useResolvedPlaces();
  const items = [
    `${ctx.people} ${people(ctx.people)}`,
    ctx.maxMinutes ? `entro ${formatMinutes(ctx.maxMinutes)}` : "tempo libero",
    places.pantryName ? `dispensa «${places.pantryName}»` : "senza dispensa",
    places.storeName ? `prezzi di ${places.storeName}` : "nessun negozio",
    ctx.budget ? `${euro(ctx.budget.cents)}${ctx.budget.mode === "per_person" ? " a persona" : " in tutto"}` : null,
    ctx.maxExtras !== null ? (ctx.maxExtras === 0 ? "niente da comprare" : `max ${ctx.maxExtras} da comprare`) : null,
  ].filter(Boolean) as string[];
  return (
    <ul className={styles.summary} aria-label="Contesto della ricerca">
      {items.map((t) => (
        <li key={t}>{t}</li>
      ))}
    </ul>
  );
}

/**
 * Context of "Scopri": nothing is mandatory (spec §4.2). People, time, budget
 * and extras stay in this browser; pantry and store are the usual preferences.
 */
export function ContextEditor({ compact = false }: { compact?: boolean }) {
  const [ctx, update] = useSearchContext();
  const places = useResolvedPlaces();
  const [budgetText, setBudgetText] = useState(ctx.budget ? (ctx.budget.cents / 100).toFixed(2).replace(".", ",").replace(",00", "") : "");
  const ids = { pantry: useId(), store: useId(), budget: useId(), mode: useId(), time: useId(), extras: useId() };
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
        <div className={f.field}>
          <label htmlFor={ids.pantry} className={f.label}>
            Dispensa
          </label>
          <select id={ids.pantry} className={f.input} value={places.pantryId ?? ""} onChange={(e) => places.setPantryId(e.target.value || null)}>
            <option value="">Nessuna</option>
            {places.pantries.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          {places.ready && places.pantries.length === 0 ? (
            <p className={f.hint}>
              <Link to="/dispense">Crea una dispensa</Link> per partire da quello che hai.
            </p>
          ) : null}
        </div>
        <div className={f.field}>
          <label htmlFor={ids.store} className={f.label}>
            Negozio
          </label>
          <select id={ids.store} className={f.input} value={places.salesContextId ?? ""} onChange={(e) => places.setContextId(e.target.value || null)}>
            <option value="">Nessuno: niente costi</option>
            {places.contexts.map((c) => (
              <option key={c.id} value={c.id}>
                {contextName(c)}
                {c.city ? ` · ${c.city}` : ""}
                {c.dataMode === "demo" ? " (demo)" : ""}
              </option>
            ))}
          </select>
        </div>
      </div>

      {compact ? null : (
        <>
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
              <p className={f.hint}>Senza dispensa ogni ingrediente è da comprare: scegli una dispensa perché il limite abbia senso.</p>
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
            <div className={f.field}>
              <label htmlFor={ids.mode} className={f.label}>
                Il budget è
              </label>
              <select
                id={ids.mode}
                className={f.input}
                value={ctx.budget?.mode ?? "total"}
                disabled={!ctx.budget}
                onChange={(e) => ctx.budget && update({ budget: { ...ctx.budget, mode: e.target.value as BudgetMode } })}
              >
                <option value="total">in tutto</option>
                <option value="per_person">a persona</option>
              </select>
            </div>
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
        </>
      )}
    </div>
  );
}
