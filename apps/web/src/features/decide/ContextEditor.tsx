import type { BudgetMode } from "@boh/contracts";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { ChevronDown, Clock, Euro, Refrigerator, ShoppingBasket, Store, Users, type LucideIcon } from "lucide-react";
import { ButtonLink } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { Chip, Stepper } from "../../components/ui/Controls.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { useSearchContext } from "../../lib/context.ts";
import f from "../forms.module.css";
import { euro, parseEuroToCents } from "../pricing/format.ts";
import { contextName, ONLY_STORE_HINT } from "../pricing/labels.ts";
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

export const FILTER_IDS = ["people", "time", "pantry", "store", "budget", "extras"] as const;
export type FilterId = (typeof FILTER_IDS)[number];

/**
 * One filter of the bar: what it is and its value, on a button that opens its control
 * underneath. The value is always written out ("quanto serve", "nessuno"): what you see is
 * what the proposals use (spec §4.2), and the thing you read is the thing you press.
 */
function Filter({
  id,
  label,
  value,
  icon,
  open,
  onOpenChange,
  attention = false,
  children,
}: {
  id: FilterId;
  label: string;
  value: string;
  icon: LucideIcon;
  open: FilterId | null;
  onOpenChange: (id: FilterId | null) => void;
  /** Not set yet, and worth setting (no store, no pantry): the value is in orange. */
  attention?: boolean;
  children: ReactNode;
}) {
  const panelId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  // The selects open their list in a portal, outside this element in the page but inside it
  // in React: React events bubble through portals, so these two flags see them, the DOM doesn't.
  const pointerInside = useRef(false);
  const blurTimer = useRef<number | undefined>(undefined);
  const isOpen = open === id;
  // The filter open right now, for the blur timer: by the time it fires another filter may be open.
  const openNow = useRef(open);
  openNow.current = open;

  useEffect(() => {
    if (!isOpen) return;
    panelRef.current?.querySelector<HTMLElement>("input:not(:disabled), button:not(:disabled), a[href]")?.focus();
    pointerInside.current = false;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (e.target !== document.body && !wrapRef.current?.contains(e.target as Node)) return;
      onOpenChange(null);
      buttonRef.current?.focus();
    };
    const onPointer = () => {
      if (!pointerInside.current) onOpenChange(null);
      pointerInside.current = false;
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [isOpen, onOpenChange]);

  useEffect(() => () => window.clearTimeout(blurTimer.current), []);

  return (
    <div
      ref={wrapRef}
      className={styles.filter}
      data-open={isOpen || undefined}
      onPointerDown={() => {
        pointerInside.current = true;
      }}
      // Tabbing out closes the panel; moving into a select's list (a portal) doesn't, and neither
      // does a click on a blank part of the panel (focus goes to the page: relatedTarget null).
      // Clicks outside are the pointerdown listener's job.
      onBlur={(e) => {
        if (!isOpen || e.relatedTarget === null || wrapRef.current?.contains(e.relatedTarget as Node)) return;
        blurTimer.current = window.setTimeout(() => {
          if (openNow.current === id) onOpenChange(null);
        }, 0);
      }}
      onFocus={() => window.clearTimeout(blurTimer.current)}
    >
      <button
        ref={buttonRef}
        type="button"
        className={styles.filterButton}
        aria-expanded={isOpen}
        aria-controls={panelId}
        // The same words as the tile, as one name: "Tempo: quanto serve".
        aria-label={`${label}: ${value}`}
        onClick={() => onOpenChange(isOpen ? null : id)}
      >
        <Icon as={icon} size={18} className={styles.filterIcon} />
        <span className={styles.filterText}>
          <span className={styles.filterLabel}>{label}</span>
          <span className={styles.filterValue} data-attention={attention || undefined}>
            {value}
          </span>
        </span>
        <Icon as={ChevronDown} size={16} className={styles.filterChevron} />
      </button>
      <div ref={panelRef} id={panelId} role="group" aria-label={label} className={styles.filterPanel} hidden={!isOpen}>
        {isOpen ? children : null}
      </div>
    </div>
  );
}

function BudgetControl() {
  const [ctx, update] = useSearchContext();
  const places = useResolvedPlaces();
  const [budgetText, setBudgetText] = useState(ctx.budget ? (ctx.budget.cents / 100).toFixed(2).replace(".", ",").replace(",00", "") : "");
  const id = useId();
  const typedCents = budgetText.trim() === "" ? null : parseEuroToCents(budgetText);
  const budgetInvalid = budgetText.trim() !== "" && typedCents === null;
  // «0» is not a budget: the field says so and no budget is used (never the one from before).
  const budgetZero = typedCents === 0;

  const setBudget = (text: string, mode: BudgetMode) => {
    setBudgetText(text);
    if (!text.trim()) return update({ budget: null });
    const cents = parseEuroToCents(text);
    if (cents === 0) return update({ budget: null });
    if (cents !== null) update({ budget: { cents, mode } });
  };

  return (
    <>
      <div className={styles.budgetRow}>
        <div className={f.field}>
          <label htmlFor={id} className={f.label}>
            Quanto vuoi spendere (€)
          </label>
          <input
            id={id}
            className={f.input}
            inputMode="decimal"
            placeholder="Nessun limite"
            value={budgetText}
            aria-invalid={budgetInvalid || budgetZero}
            aria-describedby={budgetInvalid || budgetZero ? `${id}-err` : undefined}
            onChange={(e) => setBudget(e.target.value, ctx.budget?.mode ?? "total")}
          />
          {budgetInvalid ? (
            <p id={`${id}-err`} className={f.error}>
              Scrivi una cifra in euro, ad esempio 12,50.
            </p>
          ) : budgetZero ? (
            <p id={`${id}-err`} className={f.error}>
              Il budget deve essere più di 0 €: scrivi una cifra, oppure lascia vuoto per nessun limite.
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
    </>
  );
}

/**
 * The context of "Boh, scegli tu" as one bar of filters (spec §4.2): nothing is mandatory.
 * People, time, budget and extras stay in this browser; pantry and store are the usual
 * preferences. `open` is lifted so the page can open a filter (the budget after «Ho un
 * budget», the store when the budget can't be checked).
 */
export function ContextFilters({ open, onOpenChange }: { open: FilterId | null; onOpenChange: (id: FilterId | null) => void }) {
  const [ctx, update] = useSearchContext();
  const places = useResolvedPlaces();
  const access = useAccess();
  const common = { open, onOpenChange };

  const pantryValue = places.pantryName ?? (access === "visitor" ? "con un account" : places.ready && places.pantries.length === 0 ? "da creare" : "nessuna");
  const budgetValue = ctx.budget ? `${euro(ctx.budget.cents)}${ctx.budget.mode === "per_person" ? " a persona" : " in tutto"}` : "nessun limite";
  const extrasValue = ctx.maxExtras === null ? "quanti servono" : ctx.maxExtras === 0 ? "niente" : `al massimo ${ctx.maxExtras}`;

  return (
    <div className={styles.filters}>
      <Filter id="people" label="Persone" value={`${ctx.people}`} icon={Users} {...common}>
        <Stepper label="Quante persone?" value={ctx.people} min={1} max={20} onChange={(v) => update({ people: v })} unit={people} />
      </Filter>

      <Filter id="time" label="Tempo" value={ctx.maxMinutes ? `entro ${formatMinutes(ctx.maxMinutes)}` : "quanto serve"} icon={Clock} {...common}>
        <p className={styles.panelTitle}>Quanto tempo hai?</p>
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
      </Filter>

      <Filter id="pantry" label="Dispensa" value={pantryValue} icon={Refrigerator} attention={access === "account" && places.ready && !places.pantryName} {...common}>
        {/* Pantries need an account; guests get proposals as if everything had to be bought. */}
        {access === "account" ? (
          <Select
            label="Parti da quello che hai in"
            value={places.pantryId ?? ""}
            onChange={(v) => places.setPantryId(v || null)}
            options={[{ value: "", label: "Nessuna dispensa" }, ...places.pantries.map((p) => ({ value: p.id, label: p.name }))]}
          >
            {places.ready && places.pantries.length === 0 ? (
              <p className={f.hint}>
                <Link to="/dispense">Crea una dispensa</Link> per partire da quello che hai.
              </p>
            ) : null}
          </Select>
        ) : access === "visitor" ? (
          <SignInHint>Per partire da quello che hai già in casa serve un account. Intanto contiamo tutto come da comprare.</SignInHint>
        ) : null}
      </Filter>

      <Filter id="store" label="Negozio" value={places.storeName ?? "nessuno"} icon={Store} attention={places.ready && !places.storeName} {...common}>
        <Select
          label="Prezzi di"
          value={places.salesContextId ?? ""}
          onChange={places.setContextId}
          options={[
            { value: "", label: "Nessuno: niente costi" },
            ...places.contexts.map((c) => ({
              value: c.id,
              label: `${contextName(c)}${c.city ? ` · ${c.city}` : ""}${c.dataMode === "demo" ? " (demo)" : ""}`,
            })),
          ]}
        >
          <p className={f.hint}>{places.storeSuggested ? ONLY_STORE_HINT : "Con un negozio vedi quanto spendi."}</p>
          <div className="fill-rows">
            {access === "account" ? (
              <ButtonLink variant="secondary" to="/negozi#vicini">
                Trova un negozio vicino
              </ButtonLink>
            ) : null}
            <ButtonLink variant="secondary" to="/negozi">
              Gestisci i negozi
            </ButtonLink>
          </div>
        </Select>
      </Filter>

      <Filter id="budget" label="Budget" value={budgetValue} icon={Euro} {...common}>
        <BudgetControl />
      </Filter>

      <Filter id="extras" label="Da comprare" value={extrasValue} icon={ShoppingBasket} {...common}>
        <p className={styles.panelTitle}>Quanti ingredienti sei disposto a comprare?</p>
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
      </Filter>
    </div>
  );
}
