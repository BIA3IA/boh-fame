import { CALENDAR_LIMITS, isPublicVisibility, MEAL_SLOTS, type CalendarSummary, type Meal, type MealSlot, type RecipeDetail } from "@boh/contracts";
import { addDays, mondayOf, nextMainMeal, zonedDate } from "@boh/domain";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { Stepper } from "../../components/ui/Controls.tsx";
import { DateField } from "../../components/ui/DateField.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { Window, WindowActions } from "../../components/ui/Window.tsx";
import { api, ApiError, newIdempotencyKey } from "../../lib/api.ts";
import { useSearchContext } from "../../lib/context.ts";
import f from "../forms.module.css";
import { houseLabel, useScope } from "../houses/data.ts";
import { calendarKeys, calendarsQuery, dayLong, recipeSharesQuery, SLOT_LABEL } from "./data.ts";
import { noticeOf, type PanelNotice } from "./notice.ts";
import styles from "./calendar.module.css";

/**
 * «Metti in calendario» on the recipe detail page (docs/algoritmi/calendario.md §4.1, §3.4):
 * lets an account pick a calendar («Mie» or a house), a day (`DateField`), a place and the people.
 * Putting an own private recipe in a house calendar offers «Condividi con <Casa> e metti in calendario».
 */

const SLOT_OPTIONS = MEAL_SLOTS.map((s) => ({ value: s, label: SLOT_LABEL[s] }));

function defaultSlotFor(recipe: RecipeDetail): MealSlot {
  if (recipe.categories.includes("dolci") && !recipe.categories.some((c) => c === "primi" || c === "secondi" || c === "piatti_unici")) {
    return "dessert";
  }
  if (recipe.categories.includes("colazioni_merende")) return "breakfast";
  return nextMainMeal(new Date()).meal === "pranzo" ? "lunch" : "dinner";
}

function defaultPeopleFor(recipe: RecipeDetail, target: string, fallback: number): number {
  if (recipe.yield.kind === "servings") {
    const n = Math.round(Number(target));
    if (Number.isFinite(n) && n >= CALENDAR_LIMITS.servingsMin && n <= CALENDAR_LIMITS.servingsMax) return n;
  }
  return Math.min(CALENDAR_LIMITS.servingsMax, Math.max(CALENDAR_LIMITS.servingsMin, fallback));
}

function calendarHref(calendar: CalendarSummary, date: string): string {
  const p = new URLSearchParams({ settimana: mondayOf(date) });
  if (calendar.owner.kind === "house") p.set("casa", calendar.owner.houseId);
  return `/calendario?${p}`;
}

interface PutInCalendarResult {
  date: string;
  slot: MealSlot;
  houseName: string | null;
  href: string;
}

export function PutInCalendar({ recipe, target, onClose }: { recipe: RecipeDetail; target: string; onClose: () => void }) {
  const [context] = useSearchContext();
  const { scope, houses } = useScope();
  const qc = useQueryClient();
  const today = zonedDate(new Date());
  const minDate = addDays(today, -CALENDAR_LIMITS.writeDaysBack);
  const maxDate = addDays(today, CALENDAR_LIMITS.writeDaysAhead);

  const calendars = useQuery(calendarsQuery);
  const allCalendars = calendars.data?.items ?? [];
  const isPublic = isPublicVisibility(recipe.visibility);
  const houseCalendars = allCalendars.filter((c) => c.owner.kind === "house");
  const shareQueries = useQueries({
    queries: !isPublic
      ? houseCalendars.map((c) => ({ ...recipeSharesQuery(c.owner.kind === "house" ? c.owner.houseId : ""), enabled: true }))
      : [],
  });
  const sharesReady = isPublic || shareQueries.every((q) => !q.isPending);
  const sharedHouseIds = new Set<string>();
  houseCalendars.forEach((c, i) => {
    if (c.owner.kind !== "house") return;
    const list = shareQueries[i]?.data;
    if (list?.some((s) => s.recipeId === recipe.id)) sharedHouseIds.add(c.owner.houseId);
  });

  // Which calendars can take this recipe:
  // - public or own ready: «Mie» and every house;
  // - own not ready (draft / needs_review): only «Mie» (house calendars accept ready recipes only);
  // - someone else's private recipe (shared with a house): only the houses it is shared with.
  const available = allCalendars.filter((c) => {
    if (c.owner.kind === "me") return isPublic || recipe.isOwn;
    if (recipe.status !== "ready") return false;
    if (isPublic || recipe.isOwn) return true;
    return sharedHouseIds.has(c.owner.houseId);
  });

  const defaultCalendarId = (() => {
    if (available.length === 0) return "";
    if (scope.kind === "house") {
      const hit = available.find((c) => c.owner.kind === "house" && c.owner.houseId === scope.house.id);
      if (hit) return hit.id;
    }
    const mine = available.find((c) => c.owner.kind === "me");
    return (mine ?? available[0])!.id;
  })();

  const [pickedCalendarId, setPickedCalendarId] = useState<string | null>(null);
  const selectedId = pickedCalendarId && available.some((c) => c.id === pickedCalendarId) ? pickedCalendarId : defaultCalendarId;
  const selected = available.find((c) => c.id === selectedId) ?? null;
  const selectedHouse = selected?.owner.kind === "house" ? selected.owner : null;
  const houseInfo = selectedHouse ? (houses.find((h) => h.id === selectedHouse.houseId) ?? null) : null;

  const [date, setDate] = useState(today);
  const [slot, setSlot] = useState<MealSlot>(() => defaultSlotFor(recipe));
  const [servings, setServings] = useState(() => defaultPeopleFor(recipe, target, context.people));
  const [servingsTouched, setServingsTouched] = useState(false);
  const [done, setDone] = useState<PutInCalendarResult | null>(null);
  const [notice, setNotice] = useState<PanelNotice | null>(null);

  const displayedServings = selectedHouse && !servingsTouched && houseInfo && houseInfo.memberCount > 0 ? houseInfo.memberCount : servings;
  const follows = selectedHouse !== null && !servingsTouched;
  const needsShare = selectedHouse !== null && recipe.isOwn && !isPublic && !sharedHouseIds.has(selectedHouse.houseId);

  const lastKey = useRef<{ body: string; key: string } | null>(null);
  const keyFor = (body: unknown) => {
    const json = JSON.stringify(body);
    if (lastKey.current?.body !== json) lastKey.current = { body: json, key: newIdempotencyKey() };
    return lastKey.current.key;
  };
  const sharedNow = useRef(false);

  const put = useMutation({
    // Offline it says so, instead of waiting for the network with the window held open.
    networkMode: "always",
    mutationFn: async () => {
      if (!selected) throw new ApiError(422, "VALIDATION_FAILED", "Scegli un calendario.");
      sharedNow.current = false;
      if (needsShare && selectedHouse) {
        await api(`/houses/${encodeURIComponent(selectedHouse.houseId)}/recipe-shares/${encodeURIComponent(recipe.id)}`, { method: "PUT" });
        sharedNow.current = true;
        void qc.invalidateQueries({ queryKey: calendarKeys.shares(selectedHouse.houseId) });
      }
      const body = { kind: "recipe" as const, date, slot, recipeId: recipe.id, servings: follows ? null : displayedServings };
      return api<Meal>(`/calendars/${encodeURIComponent(selected.id)}/meals`, {
        method: "POST",
        body,
        idempotencyKey: keyFor({ cal: selected.id, ...body }),
      });
    },
    onSuccess: () => {
      lastKey.current = null;
      void qc.invalidateQueries({ queryKey: calendarKeys.all });
      if (selectedHouse) void qc.invalidateQueries({ queryKey: calendarKeys.shares(selectedHouse.houseId) });
      if (selected) {
        setDone({
          date,
          slot,
          houseName: selectedHouse ? selectedHouse.houseName : null,
          href: calendarHref(selected, date),
        });
      }
    },
    onError: (err) => {
      const shared = sharedNow.current && selectedHouse ? ` La ricetta ora è condivisa con ${houseLabel(selectedHouse.houseName)}.` : "";
      const n = noticeOf(err);
      setNotice({ ...n, text: n.text + shared });
    },
  });

  const validDate = !!date && date >= minDate && date <= maxDate;
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!selected || !validDate || put.isPending) return;
    setNotice(null);
    put.mutate();
  };

  return (
    <Window title={done ? "Messa in calendario" : "Metti in calendario"} busy={put.isPending} onClose={onClose}>
      {notice ? (
        <p className={notice.tone === "error" ? styles.noticeError : styles.notice} role={notice.tone === "error" ? "alert" : "status"}>
          {notice.text}
        </p>
      ) : null}
      {done ? (
        <Done result={done} onClose={onClose} />
      ) : calendars.isPending || !sharesReady ? (
        <p className={f.hint} role="status">
          Carico i calendari…
        </p>
      ) : calendars.isError ? (
        <p className={f.error} role="alert">
          Non riusciamo a leggere i tuoi calendari. Riprova tra poco.
        </p>
      ) : available.length === 0 ? (
        <p className={f.hint}>Non hai un calendario in cui mettere questa ricetta.</p>
      ) : (
        <form className={styles.putForm} onSubmit={onSubmit} noValidate>
          <div className={styles.putFields}>
            {available.length > 1 ? (
              <Select
                label="Calendario"
                value={selectedId}
                onChange={(v) => {
                  setPickedCalendarId(v);
                  setServingsTouched(false);
                  setNotice(null);
                }}
                options={available.map((c) => ({ value: c.id, label: c.owner.kind === "house" ? houseLabel(c.owner.houseName) : "Il mio" }))}
              />
            ) : null}
            <DateField label="Giorno" value={date} onChange={setDate} min={minDate} max={maxDate} invalid={!validDate}>
              {!validDate ? (
                <p className={f.hint} role="status">
                  {date
                    ? `Scegli un giorno tra ${dayLong(minDate)} e ${dayLong(maxDate)} (da ${CALENDAR_LIMITS.writeDaysBack} giorni fa a ${CALENDAR_LIMITS.writeDaysAhead} giorni avanti).`
                    : "Scegli un giorno valido."}
                </p>
              ) : null}
            </DateField>
            <Select label="Pasto" value={slot} onChange={(v) => setSlot(v as MealSlot)} options={SLOT_OPTIONS} />
            <Stepper
              field
              label="Persone"
              value={displayedServings}
              min={CALENDAR_LIMITS.servingsMin}
              max={CALENDAR_LIMITS.servingsMax}
              onChange={(v) => {
                setServings(v);
                setServingsTouched(true);
              }}
            />
          </div>
          {selectedHouse ? (
            <p className={f.hint}>
              {follows ? "Le persone seguono chi è a tavola: se qualcuno non c'è, scendono da sole." : "Le persone restano queste, anche se cambia chi è a tavola."}
            </p>
          ) : null}
          {needsShare && selectedHouse ? (
            <p className={f.hint}>
              È una tua ricetta privata: per metterla nel calendario di {houseLabel(selectedHouse.houseName)} la condividi con la casa. Chi è in casa potrà aprirla, non modificarla; la
              condivisione si toglie da «Gestisci».
            </p>
          ) : null}
          <WindowActions>
            {/* Not `disabled` while it saves: the button would lose the focus, and Escape with it. */}
            <Button type="submit" variant="primary" disabled={!validDate || !selected} aria-disabled={put.isPending || undefined}>
              {put.isPending
                ? "Metto…"
                : needsShare && selectedHouse
                  ? `Condividi con ${houseLabel(selectedHouse.houseName)} e metti in calendario`
                  : "Metti in calendario"}
            </Button>
            <Button type="button" variant="secondary" onClick={onClose} disabled={put.isPending}>
              Annulla
            </Button>
          </WindowActions>
        </form>
      )}
    </Window>
  );
}

/** How it ended, in the same window: the page behind stays where it was. */
function Done({ result, onClose }: { result: PutInCalendarResult; onClose: () => void }) {
  // The button that was pressed is gone: the focus goes to what took its place, and is read.
  const text = useRef<HTMLParagraphElement>(null);
  useEffect(() => text.current?.focus(), []);
  return (
    <>
      <p ref={text} tabIndex={-1} className={styles.putDone}>
        {SLOT_LABEL[result.slot]} di {dayLong(result.date)}
        {result.houseName ? `, ${houseLabel(result.houseName)}` : ""}.
      </p>
      <WindowActions>
        <ButtonLink to={result.href}>Apri il calendario</ButtonLink>
        <Button variant="secondary" onClick={onClose}>
          Resta qui
        </Button>
      </WindowActions>
    </>
  );
}
