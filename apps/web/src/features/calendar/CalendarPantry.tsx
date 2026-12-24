import type { CalendarSummary } from "@boh/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId } from "react";
import { ButtonLink } from "../../components/ui/Button.tsx";
import { Select, type SelectOption } from "../../components/ui/Select.tsx";
import { api, ApiError } from "../../lib/api.ts";
import f from "../forms.module.css";
import { houseLabel, useAllPantries } from "../houses/data.ts";
import { calendarKeys } from "./data.ts";
import { noticeOf, type PanelNotice } from "./notice.ts";
import styles from "./calendar.module.css";
import own from "./CalendarSettings.module.css";

/**
 * The pantries a calendar may use (docs/algoritmi/calendario.md §9.2), each with whose it is: a house
 * calendar takes the house's, one's own takes also those of one's houses.
 */
export function useCalendarPantries(calendar: CalendarSummary): { ready: boolean; label: string; options: SelectOption[] } {
  const all = useAllPantries();
  const { owner } = calendar;
  if (owner.kind === "house") {
    return {
      ready: all.ready,
      label: `Dispensa di ${houseLabel(owner.houseName)}`,
      options: all.items.filter((p) => p.houseId === owner.houseId).map((p) => ({ value: p.id, label: p.name })),
    };
  }
  // Next to a house's, one's own says so, unless its name does already.
  const mine = (name: string) => (all.houses.length === 0 || /\bmi[ao]\b/i.test(name) ? name : `${name} (la mia)`);
  return { ready: all.ready, label: "Dispensa", options: all.items.map((p) => ({ value: p.id, label: p.houseId ? p.label : mine(p.name) })) };
}

function useChoosePantry(calendar: CalendarSummary, onNotice: (n: PanelNotice | null) => void, onSaving?: (on: boolean) => void) {
  const qc = useQueryClient();
  return useMutation({
    // Offline it says so, instead of waiting for the network with the window held open.
    networkMode: "always",
    onMutate: () => onSaving?.(true),
    mutationFn: (pantryId: string | null) => api<CalendarSummary>(`/calendars/${calendar.id}`, { method: "PATCH", body: { expectedVersion: calendar.version, pantryId } }),
    onSuccess: (now) => onNotice({ tone: "success", text: now.pantry ? `Da ora il calendario usa la dispensa «${now.pantry.name}».` : "Il calendario non usa nessuna dispensa." }),
    onError: (err) =>
      onNotice(err instanceof ApiError && err.code === "VERSION_CONFLICT" ? { tone: "error", text: "Il calendario è appena cambiato: lo abbiamo ricaricato, controlla e riprova." } : noticeOf(err)),
    onSettled: () => {
      onSaving?.(false);
      return qc.invalidateQueries({ queryKey: calendarKeys.all });
    },
  });
}

/** The pantry the calendar used was of a house one left: nothing is taken from any until one says from which (§9.2). */
export function PantryNotice({ calendar, onNotice }: { calendar: CalendarSummary; onNotice: (n: PanelNotice | null) => void }) {
  const { ready, label, options } = useCalendarPantries(calendar);
  const choose = useChoosePantry(calendar, onNotice);
  const id = useId();
  if (!calendar.pantryNotice || !ready) return null;
  return (
    <div className={styles.pantryNotice} role="group" aria-labelledby={id}>
      <p id={id}>
        {options.length > 0 ? "Scegli una dispensa: quella che usavi era di una casa in cui non sei più." : "La dispensa che usavi era di una casa in cui non sei più. Per scalare quello che cucini te ne serve una tua."}
      </p>
      {options.length > 0 ? (
        <Select label={label} labelHidden value="" onChange={(v) => v && choose.mutate(v)} options={options} disabled={choose.isPending} className={styles.pantrySelect} />
      ) : (
        <ButtonLink variant="secondary" to="/dispense" className="fill-narrow">
          Vai alla Dispensa
        </ButtonLink>
      )}
    </div>
  );
}

/** The pantries to choose from in the settings; null when there is nothing to choose. */
export function usePantryChoice(calendar: CalendarSummary): { label: string; options: SelectOption[] } | null {
  const { ready, label, options } = useCalendarPantries(calendar);
  // `pantry` is missing from a server of before; with the notice on the page, it is chosen there.
  if (!ready || calendar.pantryNotice || calendar.pantry === undefined || options.length < 2) return null;
  return { label, options };
}

/** Which pantry the calendar uses, in its settings (`CalendarSettings`). */
export function PantrySection({ calendar, choice, onNotice, onSaving }: { calendar: CalendarSummary; choice: { label: string; options: SelectOption[] }; onNotice: (n: PanelNotice | null) => void; onSaving: (on: boolean) => void }) {
  const choose = useChoosePantry(calendar, onNotice, onSaving);
  const id = useId();
  const value = calendar.pantry?.id ?? "";
  return (
    <section aria-labelledby={id} className={own.section}>
      <h3 id={id}>{choice.label}</h3>
      {/* Not `disabled` while it saves: it would lose the focus, and Escape with it. */}
      <Select label="Quale usa il calendario" value={value} onChange={(v) => v && v !== value && !choose.isPending && choose.mutate(v)} options={choice.options}>
        <p className={f.hint}>Per «Ho cucinato», le ricette proposte e «Crea la lista della spesa».</p>
      </Select>
    </section>
  );
}
