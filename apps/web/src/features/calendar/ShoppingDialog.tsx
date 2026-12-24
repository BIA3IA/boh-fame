import type { CalendarShoppingPreview, CalendarSummary, Meal, ShoppingList } from "@boh/contracts";
import { daysFrom, shoppingRangeProblem } from "@boh/domain";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ShoppingCart, X } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { Link, useNavigate } from "react-router";
import { Button } from "../../components/ui/Button.tsx";
import { DateField } from "../../components/ui/DateField.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { api, ApiError, newIdempotencyKey } from "../../lib/api.ts";
import { pantryOutlookQuery, queryKeys } from "../../lib/queries.ts";
import { cap } from "../../lib/text.ts";
import { pantryForList, useResolvedPlaces } from "../decide/resolved.ts";
import f from "../forms.module.css";
import { houseKeys, useScope } from "../houses/data.ts";
import { restockNames } from "../lists/PutInList.tsx";
import { calendarKeys } from "./data.ts";
import { defaultDays, freeEntryText, listNames, mealWhen, needsNumbers, SHOP_BUTTON, SHOP_TITLE, shoppingLead, shoppingSummary } from "./shopping.ts";
import styles from "./shopping.module.css";

const RANGE_ERROR = {
  past: "La spesa si fa da oggi in avanti.",
  order: "L'ultimo giorno viene prima del primo.",
  too_long: "Si scelgono al massimo 14 giorni.",
} as const;

/**
 * «Crea la lista della spesa» (docs/algoritmi/calendario.md §8.1, §13): the page's main action, and its dialog.
 * `quiet`: a panel is open with a main action of its own, so this one steps back to an outline.
 * `children`: the button beside it, «Riempi i giorni vuoti».
 * The words say what comes out, a list, not an errand (owner, 24/12/2026: «non si capisce affatto»).
 */
export function ShopForDays({ calendar, monday, today, quiet, children }: { calendar: CalendarSummary; monday: string; today: string; quiet: boolean; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={styles.bar}>
      {children}
      <Button variant={quiet ? "secondary" : "primary"} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <Icon as={ShoppingCart} />
        {SHOP_BUTTON}
      </Button>
      {/* React Aria's modal, not a native <dialog>: the date and list popovers must open above it. */}
      <ModalOverlay className={styles.overlay} isOpen={open} onOpenChange={setOpen} isDismissable>
        <Modal className={styles.modal}>
          <Dialog className={styles.dialog}>
            <ShoppingForm calendar={calendar} days={defaultDays(monday, today)} today={today} onClose={() => setOpen(false)} />
          </Dialog>
        </Modal>
      </ModalOverlay>
    </div>
  );
}

function ShoppingForm({ calendar, days, today, onClose }: { calendar: CalendarSummary; days: { from: string; to: string }; today: string; onClose: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const places = useResolvedPlaces();
  const { houses } = useScope();
  const houseId = calendar.owner.kind === "house" ? calendar.owner.houseId : null;
  const [from, setFrom] = useState(days.from);
  const [to, setTo] = useState(days.to);
  const [listId, setListId] = useState("");
  const [included, setIncluded] = useState<ReadonlySet<string>>(new Set());
  const [withRestock, setWithRestock] = useState(true);
  const sent = useRef({ request: "", key: "" });

  const problem = from && to ? shoppingRangeProblem(from, to, today) : null;
  const valid = from !== "" && to !== "" && problem === null;
  const preview = useQuery({
    queryKey: [...calendarKeys.all, "shopping", calendar.id, from, to, listId],
    queryFn: ({ signal }) => api<CalendarShoppingPreview>(`/calendars/${calendar.id}/shopping-list/preview?${new URLSearchParams({ from, to, ...(listId ? { listId } : {}) })}`, { signal }),
    enabled: valid,
    // Always asked again: someone in the house may have made a list a minute ago.
    staleTime: 0,
    // The choices stay on screen while the next days load.
    placeholderData: (previous) => previous,
  });
  const p = valid ? preview.data : undefined;
  const target = p?.lists.find((l) => l.id === listId) ?? null;
  const chosen = (p?.alreadyListed ?? []).filter((x) => included.has(x.meal.id));
  const count = (p?.mealCount ?? 0) + chosen.length;
  const numbered = valid && needsNumbers(daysFrom(from, to));

  // The calendar's own (calendario.md §9.2), else the one in use; none while it waits for another to be chosen.
  const own = calendar.pantry;
  const pantry = own ? (places.pantries.find((p) => p.id === own.id) ?? own) : calendar.pantryNotice ? null : pantryForList(places, houseId);
  const outlook = useQuery({ ...pantryOutlookQuery(pantry?.id ?? ""), enabled: Boolean(pantry) && !target });
  // Only what the checkbox names goes in: nothing while it loads, or for an open list (frigo.md §8.2).
  const restock = pantry && !target ? (outlook.data?.restock ?? []).filter((r) => !r.inList) : [];

  /** The error of the last request goes with the first change. */
  const change = <T,>(set: (v: T) => void) => (v: T) => {
    create.reset();
    set(v);
  };

  const create = useMutation({
    mutationFn: () => {
      const body = {
        from,
        to,
        includeListedMealIds: chosen.map((x) => x.meal.id),
        ...(target
          ? { listId: target.id, expectedVersion: target.version }
          : { pantryId: pantry?.id ?? null, salesContextId: places.salesContextId, loyaltyEligibility: places.loyalty, restock: withRestock && restock.length > 0 }),
      };
      // One key per request: sent again as it is, after an answer lost on the way, it makes one list.
      const request = JSON.stringify(body);
      if (sent.current.request !== request) sent.current = { request, key: newIdempotencyKey() };
      return api<ShoppingList>(`/calendars/${calendar.id}/shopping-list`, { method: "POST", body, idempotencyKey: sent.current.key });
    },
    onSuccess: (list) => {
      qc.setQueryData(queryKeys.list(list.id), list);
      void qc.invalidateQueries({ queryKey: queryKeys.lists, exact: true });
      void qc.invalidateQueries({ queryKey: calendarKeys.all });
      if (houseId) void qc.invalidateQueries({ queryKey: houseKeys.lists(houseId) });
      if (pantry) void qc.invalidateQueries({ queryKey: queryKeys.pantryOutlook(pantry.id) });
      onClose();
      void navigate(`/liste/${list.id}`);
    },
    onError: (err) => {
      // The calendar or a list changed meanwhile: show how things are now, then try again. Without an
      // answer the list may be there already: the choices stay, so that «Crea la lista» asks for the same.
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) void preview.refetch();
    },
  });

  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault();
        if (count > 0 && !create.isPending) create.mutate();
      }}
      noValidate
    >
      <div className={styles.head}>
        <Heading slot="title" className={styles.title}>
          {SHOP_TITLE}
        </Heading>
        <Button variant="secondary" className={styles.close} aria-label="Chiudi" onClick={onClose}>
          <Icon as={X} />
        </Button>
      </div>
      {/* What happens, said at once: which days, how many meals, which list. */}
      <p className={styles.lead}>{shoppingLead({ from, to, count: p && !preview.isPlaceholderData ? count : null, list: target?.name ?? null })}</p>
      {!houseId && houses.length > 0 ? (
        <p className={f.hint}>{houses.length === 1 ? `I pasti di ${houses[0]!.name} vanno nella spesa di casa.` : "I pasti delle tue case vanno nella spesa di ciascuna casa."}</p>
      ) : null}
      <div className={styles.days}>
        <DateField label="Dal giorno" value={from} onChange={change(setFrom)} min={today} invalid={problem === "past"} />
        <DateField label="Al giorno" value={to} onChange={change(setTo)} min={today} invalid={problem === "order" || problem === "too_long"} />
      </div>
      {problem ? (
        <p className={f.error} role="alert">
          {RANGE_ERROR[problem]}
        </p>
      ) : null}
      <Select
        label="Lista"
        className={styles.listField!}
        value={target ? listId : ""}
        onChange={change(setListId)}
        options={[{ value: "", label: "Nuova lista" }, ...(p?.lists ?? []).map((l) => ({ value: l.id, label: l.name }))]}
      />

      {preview.isError ? (
        <p className={f.error} role="alert">
          {(preview.error as Error).message}
        </p>
      ) : (
        <p className={styles.summary} role="status">
          {p ? (count + p.freeEntries.length + p.alreadyListed.length + p.inThisList === 0 ? "Nessun pasto in questi giorni." : shoppingSummary(p, chosen.length)) : valid ? "Guardo i pasti…" : ""}
        </p>
      )}
      {p?.alreadyListed.map(({ meal, lists, unsure }) => (
        <label key={meal.id} className={f.radio}>
          <input
            type="checkbox"
            checked={included.has(meal.id)}
            onChange={(e) => {
              const next = new Set(included);
              if (e.target.checked) next.add(meal.id);
              else next.delete(meal.id);
              change(setIncluded)(next);
            }}
          />
          <span>
            {cap(mealWhen(meal, numbered))} {unsure ? `forse è già in ${listNames(lists)}, che non sa più per quali pasti sono le sue ricette` : `è già in ${listNames(lists)}`}. Metti lo stesso
          </span>
        </label>
      ))}
      {p && p.freeEntries.length > 0 ? <p className={f.hint}>Non nella spesa: {p.freeEntries.map((e) => freeEntryText(e, numbered)).join("; ")}.</p> : null}

      {restock.length > 0 ? (
        <label className={f.radio}>
          <input type="checkbox" checked={withRestock} onChange={(e) => change(setWithRestock)(e.target.checked)} />
          <span>Aggiungi anche da ricomprare: {restockNames(restock.map((r) => r.ingredient.name))}</span>
        </label>
      ) : null}
      <p className={f.hint}>
        {target
          ? "Le spunte e le righe a mano restano. Dispensa e negozio sono quelli della lista."
          : `${pantry ? `Togliamo quello che c'è nella dispensa «${pantry.name}»` : "Senza dispensa: compri tutto"}; ${places.storeName ? `prezzi di ${places.storeName}` : "nessun negozio, quindi senza prezzi"}. Si cambiano nella lista.`}
      </p>
      {create.isError ? (
        <p className={f.error} role="alert">
          {(create.error as Error).message}
        </p>
      ) : null}
      <div className={f.actions}>
        <Button type="submit" disabled={!valid || !places.ready || preview.isPlaceholderData || count === 0 || create.isPending}>
          {create.isPending ? "Faccio i conti…" : target ? "Aggiungi alla lista" : "Crea la lista"}
        </Button>
        <Button variant="secondary" onClick={onClose}>
          Annulla
        </Button>
      </div>
    </form>
  );
}

/** «In lista: Spesa di sabato», with the way there, in the panel of a meal (§8.3). */
export function InLists({ meal }: { meal: Meal }) {
  if (!meal.inLists?.length) return null;
  return (
    <p className={f.hint}>
      In lista:{" "}
      {meal.inLists.map((l, i) => (
        <span key={l.id}>
          {i > 0 ? ", " : ""}
          <Link to={`/liste/${l.id}`} className={styles.listLink}>{l.name}</Link>
        </span>
      ))}
    </p>
  );
}
