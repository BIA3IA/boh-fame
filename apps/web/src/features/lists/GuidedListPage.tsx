import { GUIDED_FREE_ITEMS, Limits, type CalendarShoppingPreview, type CalendarSummary, type GuidedListCreate, type Ownership, type ShoppingList } from "@boh/contracts";
import { addDays, freeLinesToAdd, mondayOf, shoppingRangeProblem, zonedDate } from "@boh/domain";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { ConnectionBanner } from "../../components/ui/Controls.tsx";
import { DateField } from "../../components/ui/DateField.tsx";
import { Disclosure } from "../../components/ui/Disclosure.tsx";
import { PageHeader, Reading } from "../../components/ui/Page.tsx";
import { Choice } from "../../components/ui/Segmented.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError, newIdempotencyKey } from "../../lib/api.ts";
import { useOnline } from "../../lib/online.ts";
import { pantryOutlookQuery, queryKeys } from "../../lib/queries.ts";
import { DOT, cap } from "../../lib/text.ts";
import { AccountOnly, GATES } from "../account/AccountGate.tsx";
import { calendarKeys, calendarsQuery } from "../calendar/data.ts";
import { mealWhen, needsNumbers } from "../calendar/shopping.ts";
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

/** From today to Sunday (calendario.md §8.1); on Sunday, the day of the weekly shop, to the next one. */
export function guidedDays(today: string): { from: string; to: string } {
  const sunday = addDays(mondayOf(today), 6);
  return { from: today, to: today === sunday ? addDays(today, 7) : sunday };
}

/** Today in Italy, looked at again on coming back and every minute: a page left open overnight starts again from the new day. */
function useToday(): string {
  const [today, setToday] = useState(() => zonedDate(new Date()));
  useEffect(() => {
    const look = () => setToday(zonedDate(new Date()));
    const timer = window.setInterval(look, 60_000);
    window.addEventListener("focus", look);
    document.addEventListener("visibilitychange", look);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", look);
      document.removeEventListener("visibilitychange", look);
    };
  }, []);
  return today;
}

/** «1 pasto è già in un'altra lista e resta fuori», saying «forse» for those the list can't tell. */
function listedText(listed: CalendarShoppingPreview["alreadyListed"]): string | null {
  const sure = listed.filter((x) => !x.unsure).length;
  const maybe = listed.length - sure;
  const parts = [
    sure ? (sure === 1 ? "1 pasto è già in un'altra lista" : `${sure} pasti sono già in un'altra lista`) : null,
    maybe ? (maybe === 1 ? "1 pasto forse è già in un'altra lista" : `${maybe} pasti forse sono già in un'altra lista`) : null,
  ].filter(Boolean);
  if (!parts.length) return null;
  return `${parts.join(", ")}: ${listed.length === 1 ? "resta fuori" : "restano fuori"}. Per comprarli lo stesso, «Crea la lista della spesa» dal calendario.`;
}

/** The first line written by hand that can't go in: too long, or past the last allowed. */
function lineProblem(lines: readonly string[], kept: readonly string[]): string | null {
  const n = lines.findIndex((l) => l.trim().length > Limits.title);
  if (n >= 0) return `La riga ${n + 1} è troppo lunga: al massimo ${Limits.title} caratteri.`;
  if (kept.length > GUIDED_FREE_ITEMS) return `Al massimo ${GUIDED_FREE_ITEMS} righe: da «${kept[GUIDED_FREE_ITEMS]}» in poi aggiungile nella lista.`;
  return null;
}

interface Shared {
  today: string;
  freeText: string;
  setFreeText: (v: string) => void;
  storePick: string | null | undefined;
  setStorePick: (v: string | null) => void;
}

function GuidedForm({ owner, calendar, today, freeText, setFreeText, storePick, setStorePick }: { owner: Ownership; calendar: CalendarSummary | null } & Shared) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const online = useOnline();
  const places = useResolvedPlaces();
  const pantryOptions = usePantryOptions(owner);
  const houseId = owner.kind === "house" ? owner.houseId : null;
  const ids = { free: useId() };

  // The calendar: from today to Sunday, already chosen. Untouched, the days follow today.
  const [chosenDays, setChosenDays] = useState<{ from: string; to: string } | null>(null);
  const days = chosenDays ?? guidedDays(today);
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
  // The days on screen are not those of the answer yet: nothing is created from what wasn't shown.
  const looking = calendar !== null && validDays && (preview.isPending || preview.isPlaceholderData);
  const meals = p?.meals ?? [];
  const mealCount = p?.mealCount ?? 0;
  const takesMeals = calendar !== null && withCalendar && mealCount > 0;
  const calendarShown = calendar !== null && (preview.isError || mealCount > 0 || (p?.alreadyListed.length ?? 0) > 0);
  const calendarBlocked = calendar !== null && (!validDays || looking || preview.isError);

  // The calendar's pantry when its meals go in, else the one in use (condivisione.md §7.4), like «Crea la lista della spesa».
  const [pantryPick, setPantryPick] = useState<string | null | undefined>(undefined);
  // Without its meals the calendar's pantry is only the last resort, when none is in use.
  const calendarPantry = calendar?.pantry && pantryOptions.some((o) => o.value === calendar.pantry!.id) ? calendar.pantry.id : null;
  const own = takesMeals ? calendarPantry : null;
  const leftHouse = takesMeals && !own && calendar?.pantryNotice === "left_house";
  const pantryId = pantryPick !== undefined ? pantryPick : (own ?? (leftHouse ? null : (pantryForList(places, houseId)?.id ?? calendarPantry)));
  const pantryName = pantryOptions.find((o) => o.value === pantryId)?.label ?? null;
  const salesContextId = storePick !== undefined ? storePick : places.salesContextId;
  const store = places.contexts.find((c) => c.id === salesContextId) ?? null;

  // «Da ricomprare»: facts only, all already chosen (frigo.md §8.2). Shown once the pantry is known.
  const outlook = useQuery({ ...pantryOutlookQuery(pantryId ?? ""), enabled: pantryId !== null });
  const outlookFailed = pantryId !== null && outlook.isError && !outlook.data;
  const outlookBlocked = pantryId !== null && (outlook.isPending || outlookFailed);
  const restock = pantryId && !looking ? (outlook.data?.restock ?? []).filter((r) => !r.inList) : [];
  const [left, setLeft] = useState<{ pantryId: string | null; ids: ReadonlySet<string> }>({ pantryId: null, ids: new Set() });
  const leftIds = left.pantryId === pantryId ? left.ids : new Set<string>();
  const chosenRestock = restock.filter((r) => !leftIds.has(r.ingredient.id));

  // Sent as written (only blank and repeated lines go): the server leaves out those equal to a row it really makes.
  const lines = freeText.split("\n");
  const free = freeLinesToAdd(lines, []);
  const freeShown = freeLinesToAdd(lines, chosenRestock.map((r) => r.ingredient.name));
  const lineError = lineProblem(lines, free);

  const nothing = !takesMeals && chosenRestock.length === 0 && free.length === 0;
  const blocked = nothing || lineError !== null || calendarBlocked || outlookBlocked || !online;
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
      setFreeText("");
      void navigate(`/liste/${list.id}`, { replace: true });
    },
    onError: (err) => {
      // Calendar or pantry changed meanwhile: show how things are now.
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
        if (calendar) void preview.refetch();
        if (pantryId) void outlook.refetch();
      }
    },
  });
  const change = <T,>(set: (v: T) => void) => (v: T) => {
    create.reset();
    set(v);
  };
  const numbered = validDays && needsNumbers(meals.map((m) => m.date));
  const listed = p ? listedText(p.alreadyListed) : null;
  // The pantry in use is known only then: before, «Da ricomprare» would appear a moment later.
  if (!places.ready) return <Loading />;

  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault();
        if (!blocked && !create.isPending) create.mutate();
      }}
      noValidate
    >
      {calendar ? (
        // With nothing in these days only a closed row stays, to choose other days (on Sunday, next week).
        // Same tree either way: the row doesn't close while the days are being changed.
        <section className={calendarShown ? styles.source : undefined} aria-labelledby={calendarShown ? "guided-calendar" : undefined}>
          {calendarShown ? (
            <h2 id="guided-calendar" className={styles.sourceTitle}>
              Dal calendario
            </h2>
          ) : null}
          {preview.isError ? (
            <ErrorState error={preview.error} onRetry={() => void preview.refetch()} />
          ) : mealCount > 0 ? (
            <label className={f.radio}>
              <input type="checkbox" checked={withCalendar} onChange={(e) => change(setWithCalendar)(e.target.checked)} />
              <span>Le ricette di {mealsLabel(mealCount)}</span>
            </label>
          ) : p && !looking && calendarShown ? (
            <p className={styles.muted}>Nessuna ricetta da comprare in questi giorni.</p>
          ) : null}
          {looking && calendarShown ? (
            <p className={f.hint} role="status">
              Guardo i pasti…
            </p>
          ) : null}
          {listed && !looking ? <p className={f.hint}>{listed}</p> : null}
          <Disclosure
            title={calendarShown ? "Giorni" : "Ricette dal calendario"}
            hint={!validDays ? "Da scegliere" : calendarShown || looking ? dayRange(days.from, days.to, today) : `Nessuna ricetta ${dayRange(days.from, days.to, today)}`}
          >
            <div className={styles.dates}>
              <DateField label="Dal" value={days.from} min={today} invalid={problem === "past" || problem === "order"} onChange={(v) => change(setChosenDays)({ ...days, from: v })} />
              <DateField label="Al" value={days.to} min={today} invalid={problem === "order" || problem === "too_long"} onChange={(v) => change(setChosenDays)({ ...days, to: v })} />
            </div>
            {problem ? (
              <p className={f.error} role="alert">
                {RANGE_ERROR[problem]}
              </p>
            ) : null}
          </Disclosure>
        </section>
      ) : null}

      {outlookFailed ? (
        <section className={styles.source} aria-labelledby="guided-restock">
          <h2 id="guided-restock" className={styles.sourceTitle}>
            Da ricomprare
          </h2>
          <ErrorState error={outlook.error} onRetry={() => void outlook.refetch()} />
        </section>
      ) : restock.length > 0 ? (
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
                    checked={!leftIds.has(r.ingredient.id)}
                    onChange={(e) => {
                      const next = new Set(leftIds);
                      if (e.target.checked) next.delete(r.ingredient.id);
                      else next.add(r.ingredient.id);
                      change(setLeft)({ pantryId, ids: next });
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
          {calendarShown || restock.length > 0 ? "Altro da comprare" : "Cosa ti serve"}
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
          aria-invalid={lineError ? true : undefined}
          onChange={(e) => change(setFreeText)(e.target.value)}
        />
        {lineError ? (
          <p className={f.error} role="alert">
            {lineError}
          </p>
        ) : null}
        <p className={f.hint}>Una ricetta si aggiunge dopo: aprila e premi «In lista».</p>
      </section>

      <div>
        <Disclosure title="Dispensa e negozio" hint={[pantryName ? `dispensa «${pantryName}»` : "senza dispensa", store ? contextName(store) : "senza negozio"].join(DOT)}>
          <div className={styles.places}>
            <Select
              label="Dispensa"
              value={pantryId ?? ""}
              onChange={(v) => change(setPantryPick)(v || null)}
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
        {leftHouse && pantryPick === undefined ? (
          <p className={f.hint}>La dispensa del calendario era di una casa che hai lasciato: senza dispensa compri tutto. Puoi sceglierne un'altra qui sopra.</p>
        ) : null}
      </div>

      <section className={styles.preview} aria-labelledby="guided-preview" aria-live="polite">
        <h2 id="guided-preview" className={styles.sourceTitle}>
          Nella lista
        </h2>
        {nothing ? (
          <p className={f.hint}>{looking ? "Guardo i pasti…" : "Ancora niente: scegli qualcosa qui sopra."}</p>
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
            {freeShown.length > 0 ? (
              <li>
                <strong>Scritto da te:</strong> {freeShown.join(", ")}
              </li>
            ) : null}
          </ul>
        )}
        {free.length > 0 && (takesMeals || chosenRestock.length > 0) ? (
          <p className={f.hint}>Una riga scritta uguale a un ingrediente delle ricette o a una cosa da ricomprare non entra due volte.</p>
        ) : null}
      </section>

      {create.isError ? (
        <p className={f.error} role="alert">
          {(create.error as Error).message}
        </p>
      ) : null}
      <Button type="submit" variant="accent" size="large" className="fill-narrow" disabled={blocked || create.isPending}>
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
  const today = useToday();
  // What was written and the store stay when the owner changes; the calendar and the pantry don't.
  const [freeText, setFreeText] = useState("");
  const [storePick, setStorePick] = useState<string | null | undefined>(undefined);
  const asked = params.get("casa");
  const start = houses.find((h) => h.id === asked)?.id ?? (scope.kind === "house" ? scope.house.id : "me");
  const [pick, setPick] = useState<string | null>(null);
  const ownerId = pick ?? start;
  const house = houses.find((h) => h.id === ownerId) ?? null;
  const owner: Ownership = house ? { kind: "house", houseId: house.id, houseName: house.name } : { kind: "me" };
  if (!ready || calendars.isPending) return <Loading />;
  // Without the calendars a list would quietly miss its meals: say so, and try again.
  if (!calendars.data) return <ErrorState error={calendars.error} onRetry={() => void calendars.refetch()} />;
  const calendar = calendars.data.items.find((c) => (house ? c.owner.kind === "house" && c.owner.houseId === house.id : c.owner.kind === "me")) ?? null;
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
      {/* Another owner has another calendar and pantry: those choices start again. */}
      <GuidedForm key={house?.id ?? "me"} owner={owner} calendar={calendar} today={today} freeText={freeText} setFreeText={setFreeText} storePick={storePick} setStorePick={setStorePick} />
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
        <ButtonLink variant="quiet" to="/liste" className={`${styles.back} fill-narrow`}>
          Torna alle liste
        </ButtonLink>
      </Reading>
    </AccountOnly>
  );
}
