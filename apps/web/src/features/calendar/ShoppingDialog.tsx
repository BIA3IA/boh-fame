import type { CalendarShoppingPreview, CalendarSummary, Meal, ShoppingList } from "@boh/contracts";
import { daysFrom, shoppingRangeProblem } from "@boh/domain";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, ShoppingCart, X } from "lucide-react";
import { useRef, useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { Link, useNavigate } from "react-router";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { DateField } from "../../components/ui/DateField.tsx";
import { Disclosure } from "../../components/ui/Disclosure.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { api, ApiError, newIdempotencyKey } from "../../lib/api.ts";
import { pantryOutlookQuery, queryKeys } from "../../lib/queries.ts";
import { pantryForList, useResolvedPlaces } from "../decide/resolved.ts";
import f from "../forms.module.css";
import { houseKeys, useScope } from "../houses/data.ts";
import { restockNames } from "../lists/PutInList.tsx";
import { calendarKeys, daysQuery } from "./data.ts";
import fill from "./fill.module.css";
import { MealPicker } from "./MealPicker.tsx";
import { defaultDays, freeEntryText, holdingLists, holdingText, joinsByItself, mealsLabel, needsNumbers, offeredByDay, SHOP_BUTTON, SHOP_BUTTON_SHORT, SHOP_TITLE, shoppingLead, shoppingSummary } from "./shopping.ts";
import styles from "./shopping.module.css";
import own from "./MealPanel.module.css";

const RANGE_ERROR = {
  past: "La spesa si fa da oggi in avanti.",
  order: "L'ultimo giorno viene prima del primo.",
  too_long: "Si scelgono al massimo 14 giorni.",
} as const;

/**
 * «Crea la lista della spesa» (docs/algoritmi/calendario.md §8.1, §13): the page's main action, and its dialog.
 * `quiet`: a panel is open with a main action of its own, so this one steps back to an outline.
 * The words say what comes out, a list, not an errand (owner, 24/12/2026: «non si capisce affatto»).
 */
export function ShopForDays({ calendar, monday, today, quiet }: { calendar: CalendarSummary; monday: string; today: string; quiet: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={styles.bar}>
      <Button variant={quiet ? "secondary" : "primary"} aria-label={SHOP_BUTTON} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <Icon as={ShoppingCart} />
        {/* Beside the title of a phone there is room for the first words: the cart says the others. */}
        <span>
          {SHOP_BUTTON_SHORT}
          <span className={styles.rest}>{SHOP_BUTTON.slice(SHOP_BUTTON_SHORT.length)}</span>
        </span>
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
  /** What one said of a meal: in or out. The others go in unless another open list has them. */
  const [said, setSaid] = useState<ReadonlyMap<string, boolean>>(new Map());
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
  const listed = p?.alreadyListed ?? [];
  const chosen = listed.filter((x) => said.get(x.meal.id) === true);
  const out = listed.filter((x) => said.get(x.meal.id) !== true);
  const takenOut = (p?.meals ?? []).filter((m) => said.get(m.id) === false);
  const count = (p?.mealCount ?? 0) - takenOut.length + chosen.length;
  const offered = p ? offeredByDay(p) : [];
  const picked = new Set(offered.flatMap((d) => d.meals).flatMap((o) => ((said.get(o.meal.id) ?? o.lists.length === 0) ? [o.meal.id] : [])));
  /** The lists that have the meals left out: one row each, never one per meal. */
  const holding = holdingLists(out, target && p ? { ...target, count: p.inThisList } : null);
  /** Every meal of these days is in a list already, and nobody asked for it again: there is a list to open, not one to make. */
  const allListed = p !== undefined && p.mealCount === 0 && count === 0 && holding.length > 0;
  const only = allListed && holding.length === 1 ? holding[0]! : null;
  const joins = p && !allListed ? joinsByItself(p, target?.id ?? null) : null;
  // «Se aggiungi un pasto a questi giorni…» only of a list that takes the meals of every one of them.
  const onlyDays = only ? p?.lists.find((l) => l.id === only.id)?.auto?.days : undefined;
  const keepsUp = valid && onlyDays !== undefined && daysFrom(from, to).every((d) => onlyDays.includes(d));
  // The photos and the portions of «Scegli i pasti», as the calendar has them.
  const calendarDays = useQuery({ ...daysQuery(calendar.id, from, to), enabled: valid && offered.length > 0 });
  const meals = new Map((calendarDays.data?.days ?? []).flatMap((d) => d.meals).map((m) => [m.id, m]));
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
    mutationFn: (again: boolean) => {
      const body = {
        from,
        to,
        includeListedMealIds: (again ? listed : chosen).map((x) => x.meal.id),
        excludeMealIds: takenOut.map((m) => m.id),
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
      // answer the list may be there already: the choices stay, so that the button asks for the same.
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) void preview.refetch();
    },
  });

  const ready = valid && places.ready && !preview.isPlaceholderData && !create.isPending;

  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && count > 0) create.mutate(false);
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
      {/* What happens, said at once: which days, which list. Not when nothing goes in: the summary says why. */}
      {allListed ? null : <p className={styles.lead}>{shoppingLead({ from, to, list: target?.name ?? null })}</p>}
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
          {p ? shoppingSummary(p, { count, out, target: target?.name ?? null }) : valid ? "Guardo i pasti…" : ""}
        </p>
      )}
      {keepsUp ? <p className={f.hint}>Se aggiungi altri pasti a questi giorni, entrano da soli quando apri la lista.</p> : null}
      {/* Of the meals as proposed: once they are chosen by hand it would talk of others. */}
      {joins && takenOut.length === 0 && count === p?.mealCount ? <p className={f.hint}>{joins.text}</p> : null}
      {holding.length > 1 || joins ? (
        <ul className={styles.holding} aria-label="Liste aperte">
          {[...holding, ...(joins && !holding.some((l) => l.id === joins.id) ? [{ id: joins.id, name: joins.name, count: 0, maybe: 0 }] : [])].map((l) => (
            <li key={l.id}>
              <span className={styles.holdingText}>
                <span className={styles.holdingName}>{l.name}</span>
                {l.count > 0 ? <span className={styles.meta}>{holdingText(l)}</span> : null}
              </span>
              <ButtonLink to={`/liste/${l.id}`} variant="secondary" aria-label={`Apri «${l.name}»`}>
                Apri
              </ButtonLink>
            </li>
          ))}
        </ul>
      ) : null}
      {offered.length > 0 ? (
        <Disclosure title="Scegli i pasti" hint={`${picked.size} su ${offered.reduce((n, d) => n + d.meals.length, 0)}`}>
          <MealPicker
            days={offered}
            meals={meals}
            picked={picked}
            nameLists={holdingLists(listed, null).length > 1}
            onPick={(ids, on) => change(setSaid)(new Map([...said, ...ids.map((id) => [id, on] as const)]))}
          />
        </Disclosure>
      ) : null}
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
      {/* Always in view, however long the choices are. */}
      <div className={fill.foot}>
        {create.isError ? (
          <p className={`${f.error} ${styles.footError}`} role="alert">
            {(create.error as Error).message}
          </p>
        ) : null}
        {allListed ? (
          <>
            {only ? <ButtonLink to={`/liste/${only.id}`}>Apri la lista</ButtonLink> : null}
            {listed.length > 0 ? (
              <Button variant="secondary" disabled={!ready} onClick={() => create.mutate(true)}>
                {create.isPending ? "Faccio i conti…" : target ? "Aggiungili lo stesso" : "Fanne un'altra lo stesso"}
              </Button>
            ) : null}
          </>
        ) : (
          <Button type="submit" disabled={!ready || count === 0}>
            {create.isPending ? "Faccio i conti…" : target ? (count > 0 ? `Aggiungi ${mealsLabel(count)}` : "Aggiungi alla lista") : count > 0 ? `Crea lista con ${mealsLabel(count)}` : "Crea la lista"}
          </Button>
        )}
        {only && listed.length > 0 ? null : (
          <Button variant="secondary" onClick={onClose}>
            Annulla
          </Button>
        )}
      </div>
    </form>
  );
}

/** «In lista: Spesa di sabato», with the way there, in a card of the day (§8.3). */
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

/** The same in the week's panel: a row for each list, that goes there. */
export function InListsRows({ meal }: { meal: Meal }) {
  return meal.inLists?.map((l) => (
    <Link key={l.id} to={`/liste/${l.id}`} className={own.line} aria-label={`Spesa, già in lista: ${l.name}`}>
      <span className={own.lineName}>Spesa</span>
      <span className={own.lineText}>Già in «{l.name}»</span>
      <Icon as={ChevronRight} size={20} />
    </Link>
  ));
}
