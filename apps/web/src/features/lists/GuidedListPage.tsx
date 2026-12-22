import { GUIDED_FREE_ITEMS, type CalendarShoppingPreview, type CalendarSummary, type GuidedListCreate, type Ownership, type ShoppingList } from "@boh/contracts";
import { freeLinesToAdd, mondayOf, shoppingRangeProblem, zonedDate } from "@boh/domain";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { ConnectionBanner } from "../../components/ui/Controls.tsx";
import { DateField } from "../../components/ui/DateField.tsx";
import { Disclosure } from "../../components/ui/Disclosure.tsx";
import { PageHeader, Reading } from "../../components/ui/Page.tsx";
import { Choice } from "../../components/ui/Segmented.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { Loading } from "../../components/ui/Status.tsx";
import { api, ApiError, newIdempotencyKey } from "../../lib/api.ts";
import { useOnline } from "../../lib/online.ts";
import { pantryOutlookQuery, queryKeys } from "../../lib/queries.ts";
import { DOT, cap } from "../../lib/text.ts";
import { AccountOnly, GATES } from "../account/AccountGate.tsx";
import { calendarKeys, calendarsQuery } from "../calendar/data.ts";
import { defaultDays, mealWhen, needsNumbers } from "../calendar/shopping.ts";
import { pantryForList, useResolvedPlaces } from "../decide/resolved.ts";
import f from "../forms.module.css";
import { houseKeys, houseLabel, usePantryOptions, useScope } from "../houses/data.ts";
import { contextName } from "../pricing/labels.ts";
import { restockReasonText } from "../pantry/Staples.tsx";
import styles from "./guided.module.css";

/**
 * «Fai una lista» (docs/algoritmi/spesa.md §3.6): one page, no steps. Whose list, what goes in it
 * from the sources that have something, what it will hold, one tap. Nothing is written before it.
 */

const RANGE_ERROR = {
  past: "La spesa si fa da oggi in avanti.",
  order: "L'ultimo giorno viene prima del primo.",
  too_long: "Si scelgono al massimo 14 giorni.",
} as const;

const mealsLabel = (n: number) => (n === 1 ? "1 pasto" : `${n} pasti`);

function GuidedForm({ owner, calendar }: { owner: Ownership; calendar: CalendarSummary | null }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const online = useOnline();
  const places = useResolvedPlaces();
  const pantryOptions = usePantryOptions(owner);
  const houseId = owner.kind === "house" ? owner.houseId : null;
  const today = zonedDate(new Date());
  const ids = { free: useId() };

  // The calendar: from today to Sunday, already chosen (calendario.md §8.1).
  const [days, setDays] = useState(() => defaultDays(mondayOf(today), today));
  const [daysTouched, setDaysTouched] = useState(false);
  const [withCalendar, setWithCalendar] = useState(true);
  const problem = days.from && days.to ? shoppingRangeProblem(days.from, days.to, today) : null;
  const validDays = days.from !== "" && days.to !== "" && problem === null;
  const preview = useQuery({
    queryKey: [...calendarKeys.all, "shopping", calendar?.id ?? "", days.from, days.to, ""],
    queryFn: ({ signal }) => api<CalendarShoppingPreview>(`/calendars/${calendar!.id}/shopping-list/preview?${new URLSearchParams({ from: days.from, to: days.to })}`, { signal }),
    enabled: calendar !== null && validDays,
    staleTime: 0,
    placeholderData: (previous) => previous,
  });
  const p = validDays ? preview.data : undefined;
  const meals = p?.meals ?? [];
  const mealCount = p?.mealCount ?? 0;
  // Shown only when it has something; once the days were changed by hand, it stays to change them back.
  const showCalendar = calendar !== null && (mealCount > 0 || daysTouched);
  const takesMeals = showCalendar && withCalendar && mealCount > 0;

  // The calendar's pantry when its meals go in, else the one in use (condivisione.md §7.4); changed in the closed row.
  const [pantryPick, setPantryPick] = useState<string | null | undefined>(undefined);
  const [storePick, setStorePick] = useState<string | null | undefined>(undefined);
  const calendarPantry = calendar?.pantry && pantryOptions.some((o) => o.value === calendar.pantry!.id) ? calendar.pantry.id : null;
  const pantryId = pantryPick !== undefined ? pantryPick : (calendarPantry ?? pantryForList(places, houseId)?.id ?? null);
  const pantryName = pantryOptions.find((o) => o.value === pantryId)?.label ?? null;
  const salesContextId = storePick !== undefined ? storePick : places.salesContextId;
  const store = places.contexts.find((c) => c.id === salesContextId) ?? null;

  // «Da ricomprare»: facts only, all already chosen (frigo.md §8.2).
  const outlook = useQuery({ ...pantryOutlookQuery(pantryId ?? ""), enabled: pantryId !== null });
  const restock = pantryId ? (outlook.data?.restock ?? []).filter((r) => !r.inList) : [];
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const chosenRestock = restock.filter((r) => !left.has(r.ingredient.id));

  const [freeText, setFreeText] = useState("");
  const free = freeLinesToAdd(freeText.split("\n"), chosenRestock.map((r) => r.ingredient.name));
  const tooMany = free.length > GUIDED_FREE_ITEMS;

  const nothing = !takesMeals && chosenRestock.length === 0 && free.length === 0;
  const sent = useRef({ request: "", key: "" });
  const create = useMutation({
    mutationFn: () => {
      const body: GuidedListCreate = {
        houseId,
        calendar: takesMeals ? { calendarId: calendar!.id, from: days.from, to: days.to } : null,
        restockIngredientIds: chosenRestock.map((r) => r.ingredient.id),
        freeItems: free,
        pantryId,
        salesContextId,
        loyaltyEligibility: places.loyalty,
      };
      // One key per request: sent again as it is, after an answer lost on the way, it makes one list.
      const request = JSON.stringify(body);
      if (sent.current.request !== request) sent.current = { request, key: newIdempotencyKey() };
      return api<ShoppingList>("/shopping-lists/guided", { method: "POST", body, idempotencyKey: sent.current.key });
    },
    onSuccess: (list) => {
      qc.setQueryData(queryKeys.list(list.id), list);
      void qc.invalidateQueries({ queryKey: queryKeys.lists, exact: true });
      if (takesMeals) void qc.invalidateQueries({ queryKey: calendarKeys.all });
      if (houseId) void qc.invalidateQueries({ queryKey: houseKeys.lists(houseId) });
      if (pantryId) void qc.invalidateQueries({ queryKey: queryKeys.pantryOutlook(pantryId) });
      void navigate(`/liste/${list.id}`, { replace: true });
    },
    onError: (err) => {
      // Calendar or pantry changed meanwhile: show how things are now.
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
        void preview.refetch();
        void outlook.refetch();
      }
    },
  });
  const change = <T,>(set: (v: T) => void) => (v: T) => {
    create.reset();
    set(v);
  };
  const numbered = validDays && needsNumbers(meals.map((m) => m.date));
  // The pantry in use is known only then: before, «Da ricomprare» would appear a moment later.
  if (!places.ready) return <Loading />;

  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault();
        if (!nothing && !tooMany && !create.isPending) create.mutate();
      }}
      noValidate
    >
      {showCalendar ? (
        <section className={styles.source} aria-labelledby="guided-calendar">
          <h2 id="guided-calendar" className={styles.sourceTitle}>
            Dal calendario
          </h2>
          <label className={f.radio}>
            <input type="checkbox" checked={withCalendar} onChange={(e) => change(setWithCalendar)(e.target.checked)} />
            <span>
              {mealCount > 0 ? `Le ricette di ${mealsLabel(mealCount)}` : "Nessuna ricetta da comprare in questi giorni"}
            </span>
          </label>
          {p && p.alreadyListed.length > 0 ? (
            <p className={f.hint}>{p.alreadyListed.length === 1 ? "1 pasto è già in un'altra lista e resta fuori." : `${p.alreadyListed.length} pasti sono già in un'altra lista e restano fuori.`}</p>
          ) : null}
          <Disclosure title="Giorni" hint={validDays ? `${dayRange(days.from, days.to, today)}` : "Da scegliere"}>
            <div className={styles.dates}>
              <DateField
                label="Dal"
                value={days.from}
                min={today}
                invalid={problem === "past" || problem === "order"}
                onChange={(v) => {
                  setDaysTouched(true);
                  change(setDays)({ ...days, from: v });
                }}
              />
              <DateField
                label="Al"
                value={days.to}
                min={today}
                invalid={problem === "order" || problem === "too_long"}
                onChange={(v) => {
                  setDaysTouched(true);
                  change(setDays)({ ...days, to: v });
                }}
              />
            </div>
            {problem ? (
              <p className={f.error} role="alert">
                {RANGE_ERROR[problem]}
              </p>
            ) : null}
          </Disclosure>
        </section>
      ) : null}

      {restock.length > 0 ? (
        <section className={styles.source} aria-labelledby="guided-restock">
          <h2 id="guided-restock" className={styles.sourceTitle}>
            Da ricomprare
          </h2>
          <p className={f.hint}>{pantryName ? `Dalla dispensa «${pantryName}»: è finito o sta sotto la soglia.` : "È finito o sta sotto la soglia."}</p>
          <ul className={styles.checks}>
            {restock.map((r) => (
              <li key={r.ingredient.id}>
                <label className={f.radio}>
                  <input
                    type="checkbox"
                    checked={!left.has(r.ingredient.id)}
                    onChange={(e) => {
                      const next = new Set(left);
                      if (e.target.checked) next.delete(r.ingredient.id);
                      else next.add(r.ingredient.id);
                      change(setLeft)(next);
                    }}
                  />
                  <span>
                    {cap(r.ingredient.name)} <span className={styles.muted}>{restockReasonText(r).toLowerCase()}</span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className={styles.source} aria-labelledby="guided-free">
        <h2 id="guided-free" className={styles.sourceTitle}>
          {showCalendar || restock.length > 0 ? "Altro da comprare" : "Cosa ti serve"}
        </h2>
        <label htmlFor={ids.free} className={f.label}>
          Una cosa per riga
        </label>
        <textarea
          id={ids.free}
          className={`${f.input} ${styles.free}`}
          value={freeText}
          rows={4}
          placeholder={"es. latte\ncarta forno"}
          onChange={(e) => change(setFreeText)(e.target.value)}
        />
        {tooMany ? (
          <p className={f.error} role="alert">
            Al massimo {GUIDED_FREE_ITEMS} righe: le altre aggiungile nella lista.
          </p>
        ) : null}
        <p className={f.hint}>Una ricetta si aggiunge dopo: aprila e premi «In lista».</p>
      </section>

      <Disclosure title="Dispensa e negozio" hint={[pantryName ? `dispensa «${pantryName}»` : "senza dispensa", store ? contextName(store) : "senza negozio"].join(DOT)}>
        <div className={styles.places}>
          <Select
            label="Dispensa"
            value={pantryId ?? ""}
            onChange={(v) => {
              setLeft(new Set());
              change(setPantryPick)(v || null);
            }}
            options={[{ value: "", label: "Nessuna: compro tutto" }, ...pantryOptions]}
          />
          <Select
            label="Negozio"
            value={salesContextId ?? ""}
            onChange={(v) => change(setStorePick)(v || null)}
            options={[{ value: "", label: "Nessuno: niente prezzi" }, ...places.contexts.map((c) => ({ value: c.id, label: `${contextName(c)}${c.dataMode === "demo" ? " (demo)" : ""}` }))]}
          />
        </div>
        <p className={f.hint}>Senza negozio la lista ha le quantità ma non i prezzi. La dispensa toglie quello che hai già.</p>
      </Disclosure>

      <section className={styles.preview} aria-labelledby="guided-preview" aria-live="polite">
        <h2 id="guided-preview" className={styles.sourceTitle}>
          Nella lista
        </h2>
        {nothing ? (
          <p className={f.hint}>Ancora niente: scegli qualcosa qui sopra.</p>
        ) : (
          <ul className={styles.previewList}>
            {takesMeals ? (
              <li>
                <strong>Quello che manca per {mealsLabel(mealCount)}</strong>, calcolato con la dispensa:{" "}
                {meals.map((m) => `${m.title} (${mealWhen(m, numbered)})`).join(", ")}
              </li>
            ) : null}
            {chosenRestock.length > 0 ? (
              <li>
                <strong>Da ricomprare:</strong> {chosenRestock.map((r) => r.ingredient.name).join(", ")}
              </li>
            ) : null}
            {free.length > 0 ? (
              <li>
                <strong>Scritto da te:</strong> {free.join(", ")}
              </li>
            ) : null}
          </ul>
        )}
        {takesMeals && chosenRestock.length > 0 ? <p className={f.hint}>Se una ricetta usa già una cosa da ricomprare, resta una riga sola.</p> : null}
      </section>

      {create.isError ? (
        <p className={f.error} role="alert">
          {(create.error as Error).message}
        </p>
      ) : null}
      <Button type="submit" variant="accent" size="large" className="fill-narrow" disabled={nothing || tooMany || create.isPending || !online}>
        {create.isPending ? "Creo la lista…" : "Crea la lista"}
      </Button>
    </form>
  );
}

/** «da oggi a domenica», «da lunedì 28 a mercoledì 30». */
function dayRange(from: string, to: string, today: string): string {
  const d = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("it-IT", { weekday: "long", day: "numeric", timeZone: "UTC" });
  return `da ${from === today ? "oggi" : d(from)} a ${d(to)}`;
}

function GuidedListContent() {
  const [params] = useSearchParams();
  const { houses, scope, ready } = useScope();
  const calendars = useQuery(calendarsQuery);
  const asked = params.get("casa");
  const start = houses.find((h) => h.id === asked)?.id ?? (scope.kind === "house" ? scope.house.id : "me");
  const [pick, setPick] = useState<string | null>(null);
  const ownerId = pick ?? start;
  const house = houses.find((h) => h.id === ownerId) ?? null;
  const owner: Ownership = house ? { kind: "house", houseId: house.id, houseName: house.name } : { kind: "me" };
  if (!ready || calendars.isPending) return <Loading />;
  // Without the calendars the list is still made, from the rest.
  const calendar = calendars.data?.items.find((c) => (house ? c.owner.kind === "house" && c.owner.houseId === house.id : c.owner.kind === "me")) ?? null;
  return (
    <>
      {houses.length > 0 ? (
        <Choice
          label="Di chi è la lista"
          value={house ? house.id : "me"}
          onChange={setPick}
          options={[{ value: "me", label: "Mia" }, ...houses.map((h) => ({ value: h.id, label: houseLabel(h.name) }))]}
          className={styles.owner}
        />
      ) : null}
      {/* Another owner has another calendar and pantry: the choices start again. */}
      <GuidedForm key={house?.id ?? "me"} owner={owner} calendar={calendar} />
    </>
  );
}

/** Needs an account (docs/decisions.md, «Cosa serve l'account»); guests see the sign-in panel. */
export function GuidedListPage() {
  return (
    <AccountOnly title="Boh, lista nuova" gate={GATES.lists}>
      <Reading>
        <PageHeader title="Boh, lista nuova" lead="Mettiamo insieme quello che manca. Poi la lista si cambia come vuoi." />
        <ConnectionBanner />
        <GuidedListContent />
        <ButtonLink variant="quiet" to="/liste" className={styles.back}>
          Torna alle liste
        </ButtonLink>
      </Reading>
    </AccountOnly>
  );
}
