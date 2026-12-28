import type { CalendarSummary, HouseSummary, Meal, MealSlot } from "@boh/contracts";
import { CALENDAR_LIMITS } from "@boh/contracts";
import { cookingOpenOn, skippingOpenOn } from "@boh/domain";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, Info, Plus, Soup, Sparkles, Vote } from "lucide-react";
import { type ChangeEvent, type ReactNode, type RefObject, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { Stepper } from "../../components/ui/Controls.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import type { MenuAction } from "../../components/ui/Menu.tsx";
import { Segmented } from "../../components/ui/Segmented.tsx";
import { Switch } from "../../components/ui/Switch.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { useSearchContext } from "../../lib/context.ts";
import { cap } from "../../lib/text.ts";
import f from "../forms.module.css";
import { authorLabel, houseLabel } from "../houses/data.ts";
import { type Draft, draftUnsaved, editUnsaved, useMealDrafts, written } from "./kept-drafts.ts";
import { calendarKeys, commentsLabel, dayLong, houseCalendarHref, lastCommentLabel, newLabel, portionsLabel, SLOT_AT_HOUSE, SLOT_IN_SENTENCE, SLOT_LABEL, SLOT_OF_YOURS, weekdayOf } from "./data.ts";
import { canProposeAlternative } from "./choice.ts";
import { CookSection } from "./CookSection.tsx";
import { useIdempotencyKey } from "./idempotency.ts";
import { type EditAction, MealActions } from "./MealActions.tsx";
import { MealChoice } from "./MealChoice.tsx";
import { AddLeftovers, CookForAnother, EatenSection, LeftoversLine } from "./Leftovers.tsx";
import { cookForText, leftoversSummary } from "./leftovers-text.ts";
import { InLists, InListsRows } from "./ShoppingDialog.tsx";
import { noticeOf, type PanelNotice } from "./notice.ts";
import { type RecipePick, useRecipeSearch } from "./recipe-search.ts";
import { Panel } from "./Panel.tsx";
import { SlotSuggestions } from "./SlotSuggestions.tsx";
import { MealRow } from "./MealRow.tsx";
import { TablePeople, TableSection, tableSummary, warningLines } from "./TableSection.tsx";
import { DishPhoto } from "./MealTile.tsx";
import { DIETARY_HINT, MealComments } from "./MealComments.tsx";
import { useWheelShow } from "./wheel-show.ts";
import styles from "./calendar.module.css";
import own from "./MealPanel.module.css";

export { noticeOf, type PanelNotice } from "./notice.ts";

/** The notice line, with its action when it has one; the panel's and the week's. */
export function Notice({ notice }: { notice: PanelNotice | null }) {
  if (!notice) return null;
  const tone = notice.tone === "error" ? styles.noticeError : styles.notice;
  if (!notice.action && !notice.undo) {
    return (
      <p className={tone} role={notice.tone === "error" ? "alert" : "status"}>
        {notice.text}
      </p>
    );
  }
  return (
    <div className={`${tone} ${styles.noticeWithAction}`}>
      <p role="status">{notice.text}</p>
      <span className={styles.noticeButtons}>
        {notice.action ? (
          <Button variant="secondary" onClick={notice.action.run}>
            {notice.action.label}
          </Button>
        ) : null}
        {notice.undo ? (
          <Button variant="secondary" onClick={notice.undo}>
            Annulla
          </Button>
        ) : null}
      </span>
    </div>
  );
}

type Row = "cook" | "another" | "table" | "comments" | "edit";

/**
 * A meal, the same in the day (`inline`, a card) and in the week (a panel):
 * on top what it is and how to propose another dish, always in sight; below, rows that open on one
 * thing each, all closed at the start (docs/algoritmi/calendario-giornaliero.md §4). In the panel,
 * opened on one meal on purpose, the conversation is in sight too; in a card of the day it is the
 * first row, closed, because whoever scrolls the day hasn't read it (§6.1). The rows stay mounted when closed, and an
 * edit not saved yet stays with them; a comment, a note and a free text stay also when the panel
 * itself closes (`useMealDrafts`).
 */
export function MealPanel({
  meal: current,
  calendar,
  slotSize,
  window,
  today,
  wide,
  notice,
  onNotice,
  onClose,
  onChanged,
  onDeleted,
  onSwap,
  onAddAnother,
  ownInSlot = false,
  inline = false,
  photo,
  headAction,
  showComments,
  showCook,
  onHold,
}: {
  meal: Meal;
  /** The one on screen, for the pantry «Ho cucinato» takes from. */
  calendar: CalendarSummary;
  /** How many meals share its place, for «Prima» and «Dopo». */
  slotSize: number;
  window: { from: string; to: string };
  /** Today in Rome, as the server said it with the week. */
  today: string;
  wide: boolean;
  notice: PanelNotice | null;
  onNotice: (n: PanelNotice | null) => void;
  onClose: () => void;
  /** Reads the meals again; resolves once the page has them. */
  onChanged: () => Promise<unknown>;
  onDeleted: (meal: Meal) => void;
  onSwap: (meal: Meal) => void;
  /** «Aggiungi un altro» in the same place, when there is room; the day has its own under the cards. */
  onAddAnother?: (() => void) | undefined;
  /** In «Mie», a house meal in a place where one has a meal of one's own too (§3.1). */
  ownInSlot?: boolean;
  inline?: boolean;
  /** In a card of the day, of the meal it shows, which is the one of before while its wheel turns. */
  photo?: (meal: Meal) => ReactNode;
  /** While choosing what to swap with: the button that chooses this one. */
  headAction?: ReactNode;
  /** «Vedi» asked for the comments: a new number goes there, and in a card of the day opens their row. */
  showComments?: number | undefined;
  /** The same for «Sì» to «L'hai cucinato?». */
  showCook?: number | undefined;
  /** While its wheel turns, the meal as it still looks here, so the page behind doesn't tell first; then null. */
  onHold?: (meal: Meal | null) => void;
}) {
  const wheel = useWheelShow(current);
  // What is saved while the wheel turns is saved on the meal of now.
  const meal = wheel.held ? { ...wheel.held, version: current.version } : wheel.meal;
  const hold = useRef(onHold);
  useLayoutEffect(() => {
    hold.current = onHold;
  });
  useLayoutEffect(() => {
    if (!wheel.held) return;
    hold.current?.(wheel.held);
    return () => hold.current?.(null);
  }, [wheel.held]);
  const savedServings = meal.servings ?? 2;
  const [servings, setServings] = useState(savedServings);
  // Without a draft the fields are what the server says, and follow it.
  const [drafts, updateDrafts] = useMealDrafts(meal.id);
  const savedText = meal.kind === "free" ? meal.title : "";
  const savedNote = meal.note ?? "";
  const textDraft = meal.kind === "free" ? drafts.freeText : undefined;
  const text = textDraft?.text ?? savedText;
  const note = drafts.note?.text ?? savedNote;
  const [open, setOpen] = useState<ReadonlySet<Row>>(new Set());
  const [cookDraft, setCookDraft] = useState(false);
  const [cookSeen, setCookSeen] = useState(false);
  const [anotherDraft, setAnotherDraft] = useState(false);
  const [action, setAction] = useState<EditAction | null>(null);
  // Half done in a row and not saved: a guest, a day to move to.
  const [guestDraft, setGuestDraft] = useState(false);
  const [moveDraft, setMoveDraft] = useState(false);
  const [proposing, setProposing] = useState(false);
  const [pickerSlot, setPickerSlot] = useState<HTMLElement | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const cookToggle = useRef<HTMLButtonElement>(null);
  const tableToggle = useRef<HTMLButtonElement>(null);
  const commentsToggle = useRef<HTMLButtonElement>(null);
  const commentsTitle = useRef<HTMLHeadingElement>(null);
  const newFrom = useRef<HTMLParagraphElement>(null);
  const proposeButton = useRef<HTMLButtonElement>(null);
  const commentsId = useId();
  const proposeId = useId();
  const cookId = useId();
  const tableId = useId();
  const hintId = useId();
  const [hintOpen, setHintOpen] = useState(false);
  const moreButton = useRef<HTMLButtonElement>(null);
  const portionsBox = useRef<HTMLFormElement>(null);
  const editToggle = useRef<HTMLButtonElement>(null);
  // After the form that had the focus is gone from the page, not before.
  const [toTitle, setToTitle] = useState(false);
  useEffect(() => {
    if (!toTitle) return;
    title.current?.focus();
    setToTitle(false);
  }, [toTitle]);
  const undecided = meal.kind === "undecided";
  const inWindow = meal.date >= window.from && meal.date <= window.to;
  const writable = inWindow && !meal.readOnly;
  // A meal to be decided has its people from the start: whatever recipe is chosen takes them (§3.1).
  const leftovers = meal.kind === "leftovers";
  const hasPeople = meal.kind === "recipe" || leftovers || (undecided && meal.servings !== null);
  const toggle = (row: Row) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(row)) next.add(row);
      return next;
    });
  useEffect(() => {
    if (open.has("cook")) setCookSeen(true);
  }, [open]);

  useEffect(() => {
    if (!showComments) return;
    setOpen((prev) => new Set(prev).add("comments"));
    (commentsToggle.current ?? commentsTitle.current)?.focus();
  }, [showComments]);
  useEffect(() => {
    if (!showCook) return;
    setOpen((prev) => new Set(prev).add("cook"));
    cookToggle.current?.focus();
  }, [showCook]);

  // The meal changed on the server (a move, a save, another tab, or someone at the table, which
  // changes the people without the version): the number follows it, unless it holds an edit not
  // saved yet, which stays.
  const serverServings = useRef(savedServings);
  useEffect(() => {
    const before = serverServings.current;
    serverServings.current = savedServings;
    setServings((v) => (v === before ? savedServings : v));
  }, [savedServings]);
  // The same for the words: a draft with nothing to save gives way to what the meal says now.
  useEffect(() => {
    const now = { freeText: savedText, note: savedNote };
    updateDrafts((d) => {
      const drop = (["freeText", "note"] as const).filter((k) => d[k] && !draftUnsaved(d[k], now[k]));
      return drop.length ? { ...d, ...Object.fromEntries(drop.map((k) => [k, undefined])) } : d;
    });
  }, [savedText, savedNote, updateDrafts]);

  // What an open form was about is gone when the meal becomes to be decided, or is decided.
  const kind = useRef(meal.kind);
  useEffect(() => {
    if (kind.current === meal.kind) return;
    kind.current = meal.kind;
    setAction(null);
    setProposing(false);
  }, [meal.kind]);

  const patch = (body: { servings?: number; followTable?: boolean; text?: string; note?: string | null }) => api<Meal>(`/meals/${meal.id}`, { method: "PATCH", body: { expectedVersion: meal.version, ...body } });
  const save = useMutation({
    mutationFn: patch,
    onSuccess: () => onNotice({ tone: "success", text: "Salvato." }),
    onError: (err) => onNotice(noticeOf(err)),
    onSettled: async (now, _err, sent) => {
      await onChanged();
      // Only once the page has the meal again, or the field would show the words of before; and
      // here, not in an effect, because the panel may be closed by now.
      if (!now) return;
      // What was written while it was being saved starts from what was saved.
      const after = (draft: Draft | undefined, saved: string) => (draft && draft.text.trim() !== saved ? { ...draft, from: saved } : undefined);
      updateDrafts((d) => ({
        ...d,
        ...(sent.text !== undefined ? { freeText: after(d.freeText, sent.text) } : {}),
        ...(sent.note !== undefined ? { note: after(d.note, sent.note ?? "") } : {}),
      }));
    },
  });
  const follow = useMutation({
    // Turned off with a number written and not saved, that number is the one by hand: it is saved,
    // which turns it off too.
    mutationFn: (followTable: boolean) => patch(!followTable && servings !== meal.servings ? { servings } : { followTable }),
    onSuccess: (now, followTable) => {
      onNotice(null);
      // Turned on, the people chosen by hand give way to who is at the table.
      if (followTable && now.servings !== null) setServings(now.servings);
    },
    onError: (err) => onNotice(noticeOf(err)),
    onSettled: onChanged,
  });

  const table = meal.table;
  const servingsDirty = hasPeople && servings !== meal.servings && !follow.isPending;
  const textDirty = draftUnsaved(textDraft, savedText);
  const noteDirty = draftUnsaved(drafts.note, savedNote);
  // With the thread closed or full there is nowhere to send a new one.
  const canComment = !!meal.comments?.open && meal.comments.count < CALENDAR_LIMITS.commentsPerMeal;
  const commentDirty = (canComment && !!drafts.comment?.trim()) || Object.values(drafts.edits ?? {}).some(editUnsaved);
  const saving = (key: "servings" | "words") => save.isPending && ("servings" in save.variables ? "servings" : "words") === key;
  // Changed by someone else under what one is writing: said next to the field, before saving over it.
  const changedText = textDirty && !saving("words") && textDraft?.from !== savedText ? `Intanto la voce è cambiata: ora dice «${savedText}». Se salvi, la tua la sostituisce.` : null;
  const changedNote =
    noteDirty && !saving("words") && drafts.note?.from !== savedNote
      ? savedNote
        ? `Intanto la nota è cambiata: ora dice «${savedNote}». Se salvi, la tua la sostituisce.`
        : "Intanto la nota è stata tolta. Se salvi, resta la tua."
      : null;
  // «Salva» goes once saved: the row it was in takes the focus it had.
  useFocusWhenGone(servingsDirty, inline ? tableToggle : portionsBox);
  useFocusWhenGone(textDirty || noteDirty, editToggle);
  useFocusWhenGone(proposing, inline ? proposeButton : moreButton);

  const warnings = warningLines(meal);
  // What was cooked stays as it was (calendario.md §4.4).
  const cooked = !!meal.cooked;
  const portions = writable && hasPeople && !cooked;
  const facts = [
    // Who pressed «Mangiati» isn't who ate them.
    meal.cooked && leftovers ? "mangiati" : meal.cooked ? (meal.cooked.by ? `cucinato da ${authorLabel(meal.cooked.by)}` : "cucinato") : meal.skipped ? "saltato" : null,
    // «0 a tavola, 4 porzioni» says nothing: that nobody is there is on the row «A tavola».
    inline && table && table.size > 0 ? `${table.size} a tavola` : null,
    hasPeople && meal.servings !== null && (inline || !portions) ? portionsLabel(meal.servings) : null,
    cookForText(meal),
    meal.kind === "free" ? "non entra nella spesa" : null,
    !inline && meal.createdBy ? `messo da ${authorLabel(meal.createdBy)}` : null,
  ].filter((x) => x !== null);
  const alternative = canProposeAlternative(meal, today) && writable && !cooked ? (meal.houseId ? "Proponi un altro piatto" : "Aggiungi un'alternativa") : null;
  const name = undecided ? "Da decidere" : meal.title;
  const recipeHref = meal.recipe?.available && meal.recipe.id ? `/ricette/${meal.recipe.id}${meal.recipe.slug ? `/${meal.recipe.slug}` : ""}` : null;
  // «Ho cucinato» (§9.1), and what one can take back. Without `cooked` the server is one of before.
  const cookRow =
    writable && meal.kind === "recipe" && meal.cooked !== undefined && (cooked || meal.recipe?.available ? cookingOpenOn(meal.date, today) : !!meal.skipped && skippingOpenOn(meal.date, today));

  const eatenRow = writable && leftovers && meal.cooked !== undefined && cookingOpenOn(meal.date, today);
  // Also once cooked: that there is some left is often seen only then. Without `leftovers` the server is one of before.
  const anotherRow = writable && meal.kind === "recipe" && meal.leftovers !== undefined && !meal.skipped && !!meal.recipe?.available;
  const doneWithCook = () => {
    const at = document.activeElement;
    if (at === document.body || cookToggle.current?.closest("div")?.contains(at)) cookToggle.current?.focus({ preventScroll: true });
    setOpen((prev) => new Set([...prev].filter((r) => r !== "cook")));
  };

  // Private notes on one's own meals; a house meal's comments are read in the house calendar, not in «Mie» (§7.1).
  const comments = meal.readOnly ? undefined : meal.comments;
  const commentsName = comments && comments.count > 0 ? `Commenti (${comments.count})` : "Commenti";

  // Once there it stays while the panel is open: gone when they are read, it would move what one reads.
  const toComments = useRef(false);
  toComments.current = !!comments && !inline && (toComments.current || comments.unread > 0 || undecided);
  const goTo = (el: HTMLElement | null) => {
    el?.focus({ preventScroll: true });
    el?.scrollIntoView?.({ block: "start" });
  };

  const followRow = table ? (
    <div className={styles.ruled}>
      <Switch
        label="Porzioni come chi è a tavola"
        word={(follow.isPending ? follow.variables : meal.followTable) ? "Sì" : "No"}
        checked={follow.isPending ? follow.variables : meal.followTable}
        pending={follow.isPending}
        onChange={(next) => follow.mutate(next)}
      >
        Come chi è a tavola
      </Switch>
      {meal.followTable && table.size === 0 && meal.servings !== null ? <p className={f.hint}>Nessuno a tavola: restano {portionsLabel(meal.servings)}.</p> : null}
    </div>
  ) : null;

  const portionRows = portions ? (
    <form
      ref={portionsBox}
      tabIndex={-1}
      aria-label="Porzioni"
      className={inline ? undefined : own.portions}
      onSubmit={(e) => {
        e.preventDefault();
        if (servingsDirty && !save.isPending) save.mutate({ servings });
      }}
      noValidate
    >
      <Stepper row label="Porzioni" value={servings} min={CALENDAR_LIMITS.servingsMin} max={CALENDAR_LIMITS.servingsMax} onChange={setServings} />
      {servingsDirty ? (
        <div className={styles.saveRow}>
          {meal.followTable ? <p className={f.hint}>Salvando, restano {portionsLabel(servings)} anche se cambia chi è a tavola.</p> : null}
          <Button type="submit" variant="secondary" aria-disabled={saving("servings") || undefined}>
            {saving("servings") ? "Salvo…" : "Salva"}
          </Button>
        </div>
      ) : null}
      {inline ? followRow : null}
    </form>
  ) : null;

  // The parts the card of the day and the week's panel both have.
  const remarks = (
    <>
      {meal.recipe && !meal.recipe.available ? (
        <p className={styles.warn}>
          {meal.recipe.unavailable === "not_shared" ? "Ricetta non più condivisa con la casa" : "Ricetta non più disponibile"}: resta il titolo, e il pasto non entra nella spesa.
        </p>
      ) : null}
      {meal.recipe?.available && !meal.recipe.yieldInServings ? <p className={f.hint}>La ricetta non dice un numero preciso di persone: le dosi restano quelle scritte.</p> : null}
      {warnings.length ? (
        <div role="note">
          {warnings.map((w) => (
            <p key={w} className={styles.warn}>
              {w}
            </p>
          ))}
          {writable ? <p className={f.hint}>Puoi togliere qualcuno da «A tavola» o cambiare ricetta.</p> : null}
        </div>
      ) : null}
    </>
  );
  const whereItChanges = (
    <>
      {meal.readOnly && ownInSlot && meal.houseName ? (
        <p className={styles.readOnlyLine}>
          Hai anche {SLOT_OF_YOURS[meal.slot]} {weekdayOf(meal.date)}: ci sei {SLOT_AT_HOUSE[meal.slot]} di casa?
        </p>
      ) : null}
      {meal.readOnly && meal.houseId && meal.houseName ? (
        <>
          <p className={styles.readOnlyLine}>
            Pasto di {houseLabel(meal.houseName)}: si cambia nel calendario della casa
            {meal.comments?.count ? ` (${commentsLabel(meal.comments.count)}: si leggono lì)` : ""}.
          </p>
          <ButtonLink variant="secondary" to={houseCalendarHref(meal.houseId, meal.date)} className={`${styles.openHouse} fill-narrow`}>
            Apri in {houseLabel(meal.houseName)}
          </ButtonLink>
        </>
      ) : !writable ? (
        <p className={f.hint}>{inWindow ? "Questo pasto non si cambia da qui." : "Questo giorno non si cambia più."}</p>
      ) : null}
    </>
  );
  const choice = (
    <>
      <Notice notice={notice} />
      <MealChoice
        meal={meal}
        wheel={wheel}
        wide={wide}
        writable={writable}
        today={today}
        inline={inline}
        level={inline ? 5 : 4}
        onNotice={onNotice}
        onChanged={() => void onChanged()}
        alternative={{
          open: proposing,
          slot: pickerSlot,
          onClose: () => setProposing(false),
          onProposed: () => {
            setProposing(false);
            setToTitle(true);
          },
        }}
      />
    </>
  );
  const cook =
    open.has("cook") || cookSeen ? (
      <CookSection
        meal={meal}
        calendar={calendar}
        onNotice={onNotice}
        onChanged={onChanged}
        onDraft={setCookDraft}
        onDone={doneWithCook}
      />
    ) : null;
  const words = (
    <form
      className={styles.editForm}
      onSubmit={(e) => {
        e.preventDefault();
        if (save.isPending || (textDirty && !text.trim())) return;
        const body = { ...(textDirty ? { text: text.trim() } : {}), ...(noteDirty ? { note: note.trim() || null } : {}) };
        if (Object.keys(body).length) save.mutate(body);
      }}
      noValidate
    >
      {meal.kind === "free" ? <TextField label="Voce libera" value={text} maxLength={CALENDAR_LIMITS.freeText} warning={changedText} onChange={(v) => updateDrafts((d) => ({ ...d, freeText: written(d.freeText, savedText, v) }))} /> : null}
      <TextField label="Nota" lines={2} value={note} maxLength={CALENDAR_LIMITS.note} placeholder="Es. scongela il pesce la sera prima" warning={changedNote} onChange={(v) => updateDrafts((d) => ({ ...d, note: written(d.note, savedNote, v) }))} />
      {textDirty || noteDirty ? (
        <Button type="submit" variant="secondary" disabled={textDirty && !text.trim()} aria-disabled={saving("words") || undefined}>
          {saving("words") ? "Salvo…" : "Salva"}
        </Button>
      ) : null}
    </form>
  );

  const card = (
    <>
      <div className={styles.mealHead}>
        {photo?.(meal)}
        <div className={styles.mealHeadText}>
          <h4 ref={title} tabIndex={-1} className={styles.mealName}>
            {recipeHref ? <Link to={recipeHref}>{name}</Link> : name}
          </h4>
          {facts.length ? <p className={`${styles.facts} num`}>{cap(facts.join(", "))}</p> : null}
          <LeftoversLine meal={meal} writable={writable} />
          {meal.note ? <p className={styles.noteText}>{meal.note}</p> : null}
          {meal.createdBy ? <p className={styles.facts}>Messo da {authorLabel(meal.createdBy)}.</p> : null}
          {remarks}
          <InLists meal={meal} />
          {whereItChanges}
          {headAction}
        </div>
      </div>
      <div className={styles.mealMain}>
        {choice}
        {/* The form takes the place of the button, right under the dish it is an alternative to. */}
        {proposing ? (
          <div ref={setPickerSlot} />
        ) : alternative ? (
          <div className={styles.propose}>
            <Button ref={proposeButton} variant="secondary" className="fill-narrow" aria-describedby={proposeId} onClick={() => setProposing(true)}>
              {alternative}
            </Button>
            <p id={proposeId} className={f.hint}>
              {meal.houseId ? "Poi ognuno vota i piatti che gli vanno." : "Così scegli dopo tra più piatti."}
            </p>
          </div>
        ) : null}
      </div>
      <div className={styles.rows}>
        {comments ? (
          <MealRow
            level={5}
            title={commentsName}
            pill={comments.unread > 0 ? newLabel(comments) : null}
            unsaved={commentDirty}
            // Open, the last comment is in the list right below.
            summary={open.has("comments") ? null : lastCommentLabel(comments)}
            open={open.has("comments")}
            onToggle={() => toggle("comments")}
            toggleRef={commentsToggle}
          >
            <MealComments meal={meal} today={today} active={open.has("comments")} onChanged={() => void onChanged()} />
          </MealRow>
        ) : null}
        {cookRow ? (
          <MealRow
            level={5}
            title={cooked ? "Cucinato" : "Ho cucinato"}
            summary={cooked ? (meal.cooked!.inMyHistory ? "nel tuo storico" : "non nel tuo storico") : meal.skipped ? "saltato" : "com'è andata, dispensa"}
            unsaved={cookDraft}
            open={open.has("cook")}
            onToggle={() => toggle("cook")}
            toggleRef={cookToggle}
          >
            {cook}
          </MealRow>
        ) : null}
        {eatenRow ? (
          <MealRow level={5} title="Mangiati" summary={cooked ? "già segnati" : "da segnare"} open={open.has("cook")} onToggle={() => toggle("cook")} toggleRef={cookToggle}>
            <EatenSection meal={meal} onNotice={onNotice} onChanged={onChanged} onDone={doneWithCook} />
          </MealRow>
        ) : null}
        {anotherRow ? (
          <MealRow
            level={5}
            title={cooked ? "Avanzi per un altro pasto" : "Cucina anche per un altro pasto"}
            // With none the title says it all, and a phone has no room for more.
            summary={meal.leftovers?.length ? leftoversSummary(meal) : null}
            unsaved={anotherDraft}
            open={open.has("another")}
            onToggle={() => toggle("another")}
          >
            <CookForAnother meal={meal} window={window} onNotice={onNotice} onChanged={onChanged} onDraft={setAnotherDraft} />
          </MealRow>
        ) : null}
        {table || portions ? (
          <MealRow
            level={5}
            title={table ? "A tavola" : "Porzioni"}
            unsaved={servingsDirty || guestDraft}
            summary={table ? tableSummary(table) : portionsLabel(servings)}
            open={open.has("table")}
            onToggle={() => toggle("table")}
            toggleRef={tableToggle}
          >
            {table ? <TableSection meal={meal} writable={writable} onlyMe={meal.readOnly && inWindow} onNotice={onNotice} onChanged={onChanged} onDraft={setGuestDraft} /> : null}
            {portionRows}
          </MealRow>
        ) : null}
        {writable ? (
          <MealRow
            level={5}
            title="Modifica"
            unsaved={textDirty || noteDirty || moveDraft}
            summary={cooked ? "nota, copia" : undecided ? "nota, giorno" : meal.kind === "free" ? "testo, nota, giorno" : leftovers ? "nota, origine, giorno" : "nota, piatto, giorno"}
            open={open.has("edit")}
            onToggle={() => toggle("edit")}
            toggleRef={editToggle}
          >
            {words}
            <MealActions
              meal={meal}
              slotSize={slotSize}
              window={window}
              today={today}
              action={action}
              onAction={setAction}
              onNotice={onNotice}
              onChanged={onChanged}
              onDeleted={onDeleted}
              onSwap={onSwap}
              onDraft={setMoveDraft}
            />
          </MealRow>
        ) : null}
      </div>
    </>
  );
  if (inline) return card;

  // The panel of the week: what it is and what one does with it on top, then who is there, one line
  // for each other thing, and the conversation at the end.
  const eatable = cookRow || eatenRow;
  const tableWord = open.has("table") ? "Fatto," : guestDraft ? "Da salvare," : "Modifica";
  const canEditTable = writable || (meal.readOnly && inWindow);
  const anotherLabel = `Aggiungi un altro pasto ${SLOT_IN_SENTENCE[meal.slot]}`;
  const more: MenuAction[] = [
    ...(alternative && !proposing ? [{ id: "propose", label: alternative, icon: Vote, onAction: () => setProposing(true) }] : []),
    ...(onAddAnother ? [{ id: "another", label: anotherLabel, icon: Plus, onAction: onAddAnother }] : []),
  ];
  return (
    <Panel
      title={`${SLOT_LABEL[meal.slot]}, ${dayLong(meal.date)}`}
      wide={wide}
      onClose={onClose}
      hero={undecided ? undefined : <DishPhoto meal={meal} className={own.photo} />}
    >
      <div className={styles.mealHeadText}>
        <h3 ref={title} tabIndex={-1} className={own.name}>
          {name}
        </h3>
        {facts.length ? <p className={`${own.facts} num`}>{cap(facts.join(", "))}</p> : null}
        <LeftoversLine meal={meal} writable={writable} from="Altro" />
        {meal.note && !writable ? <p className={styles.noteText}>{meal.note}</p> : null}
        {remarks}
        {whereItChanges}
        {/* Long options, or old messages, can keep the conversation or what is new in it off screen. */}
        {toComments.current ? (
          <Button variant="secondary" className={`${styles.toComments} fill-narrow`} onClick={() => goTo(newFrom.current ?? commentsTitle.current)}>
            Vai ai commenti{comments && comments.unread > 0 ? ` (${newLabel(comments)})` : ""}
          </Button>
        ) : null}
      </div>
      {portionRows}
      {recipeHref || eatable ? (
        <div className={own.acts}>
          {recipeHref ? <ButtonLink to={recipeHref}>Apri la ricetta</ButtonLink> : null}
          {eatable ? (
            <Button ref={cookToggle} variant="secondary" aria-expanded={open.has("cook")} aria-controls={cookId} onClick={() => toggle("cook")}>
              {cooked ? <Icon as={Check} size={18} /> : null}
              {eatenRow ? "Mangiati" : cooked ? "Cucinato" : "Ho cucinato"}
            </Button>
          ) : null}
          {eatable ? (
            <div id={cookId} role="group" aria-label={eatenRow ? "Mangiati" : cooked ? "Cucinato" : "Ho cucinato"} hidden={!open.has("cook")} className={own.opened}>
              {cookRow ? cook : <EatenSection meal={meal} onNotice={onNotice} onChanged={onChanged} onDone={doneWithCook} />}
            </div>
          ) : null}
          {cookDraft && !open.has("cook") ? <p className={own.unsaved}>«Ho cucinato» è da salvare.</p> : null}
        </div>
      ) : null}
      <div className={styles.mealMain}>
        {choice}
        {proposing ? <div ref={setPickerSlot} /> : null}
      </div>
      {writable ? (
        <MealActions
          meal={meal}
          slotSize={slotSize}
          window={window}
          today={today}
          action={action}
          onAction={setAction}
          onNotice={onNotice}
          onChanged={onChanged}
          onDeleted={onDeleted}
          onSwap={onSwap}
          onDraft={setMoveDraft}
          more={more}
          moreRef={moreButton}
        />
      ) : onAddAnother ? (
        // A meal of a house seen from «Mie» has no «Altro»: the place it is in still takes one's own.
        <Button variant="secondary" className={`${styles.addAnother} fill-narrow`} onClick={onAddAnother}>
          <Icon as={Plus} size={18} />
          {anotherLabel}
        </Button>
      ) : null}
      {table ? (
        <section className={own.section} aria-labelledby={tableId}>
          <div className={own.sectionHead}>
            <h4 id={tableId} className={styles.sectionTitle}>
              A tavola
            </h4>
            {canEditTable ? (
              <button ref={tableToggle} type="button" className={own.edit} aria-expanded={open.has("table")} aria-controls={`${tableId}-in`} aria-label={`${tableWord} chi è a tavola`} onClick={() => toggle("table")}>
                {tableWord.replace(",", "")}
              </button>
            ) : null}
          </div>
          {open.has("table") ? null : <TablePeople table={table} />}
          {canEditTable ? (
            <div id={`${tableId}-in`} role="group" aria-label="A tavola" hidden={!open.has("table")}>
              <TableSection meal={meal} writable={writable} onlyMe={meal.readOnly && inWindow} onNotice={onNotice} onChanged={onChanged} onDraft={setGuestDraft} />
              {portions ? followRow : null}
            </div>
          ) : null}
        </section>
      ) : null}
      <div className={own.lines}>
        {writable ? (
          <MealRow
            line
            level={4}
            title={meal.kind === "free" ? "Testo e nota" : "Nota"}
            unsaved={textDirty || noteDirty}
            summary={meal.note ?? "nessuna"}
            open={open.has("edit")}
            onToggle={() => toggle("edit")}
            toggleRef={editToggle}
          >
            {words}
          </MealRow>
        ) : null}
        {anotherRow ? (
          <MealRow line level={4} title="Avanzi" summary={meal.leftovers?.length ? leftoversSummary(meal) : "nessuno"} unsaved={anotherDraft} open={open.has("another")} onToggle={() => toggle("another")}>
            <CookForAnother meal={meal} window={window} onNotice={onNotice} onChanged={onChanged} onDraft={setAnotherDraft} />
          </MealRow>
        ) : null}
        <InListsRows meal={meal} />
      </div>
      {comments ? (
        <section className={own.conversation} aria-labelledby={commentsId}>
          <div className={own.sectionHead}>
            <h4 ref={commentsTitle} id={commentsId} tabIndex={-1} className={styles.sectionTitle}>
              {commentsName}
            </h4>
            {/* Dietary needs belong in the private table fields, never in the conversation. */}
            {canComment && meal.houseId ? (
              <button type="button" className={own.info} aria-expanded={hintOpen} aria-controls={hintId} aria-label="Allergie nei commenti" title="Allergie nei commenti" onClick={() => setHintOpen((v) => !v)}>
                <Icon as={Info} />
              </button>
            ) : null}
          </div>
          {canComment && meal.houseId ? (
            <p id={hintId} hidden={!hintOpen} className={f.hint}>
              {DIETARY_HINT}
            </p>
          ) : null}
          <MealComments meal={meal} today={today} active pinned hintId={hintId} newFrom={newFrom} onChanged={() => void onChanged()} />
        </section>
      ) : null}
    </Panel>
  );
}

/** When `shown` turns off and the focus was on what it showed, `to` takes it, without scrolling. */
function useFocusWhenGone(shown: boolean, to: RefObject<HTMLElement | null>) {
  const before = useRef(shown);
  useEffect(() => {
    if (before.current && !shown && document.activeElement === document.body) to.current?.focus({ preventScroll: true });
    before.current = shown;
  }, [shown, to]);
}

function TextField({ label, value, onChange, maxLength, placeholder, lines, warning }: { label: string; value: string; onChange: (v: string) => void; maxLength: number; placeholder?: string; lines?: number; warning: string | null }) {
  const id = useId();
  const common = { id, "aria-describedby": warning ? `${id}-w` : undefined, value, maxLength, placeholder, onChange: (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange(e.target.value) };
  return (
    <div className={`${f.field} ${styles.shortField}`}>
      <label htmlFor={id} className={f.label}>
        {label}
      </label>
      {lines ? <textarea {...common} rows={lines} className={`${f.input} ${styles.textarea}`} /> : <input {...common} className={f.input} autoComplete="off" />}
      {warning ? (
        <p id={`${id}-w`} role="status" className={styles.warn}>
          {warning}
        </p>
      ) : null}
    </div>
  );
}

/**
 * «Aggiungi» on a place: a recipe from the catalog and your own, or a free text (§4.1). In a
 * house calendar the recipes shared with the house are there too, and one's own private
 * recipe goes in with «Condividi con Casa Milano e metti in calendario» (§3.4): the house
 * calendar takes only what everyone in the house can open. Opened from a whole day, the place is
 * chosen on top, with `slot` already taken; what one has written stays when it changes.
 */
export function AddPanel({
  calendarId,
  house,
  tableSize,
  date,
  slot: firstSlot,
  places,
  canDecideLater,
  wide,
  onClose,
  onAdded,
  onLateError,
}: {
  calendarId: string;
  house: HouseSummary | null;
  /** Who is at the house's table that day, from the week on screen; null in the personal calendar. */
  tableSize: number | null;
  date: string;
  slot: MealSlot;
  /** The places to choose from; without, it is `slot` and nothing asks. */
  places?: MealSlot[] | undefined;
  /** A meal to be decided goes only from today on: one proposes until the end of its day. */
  canDecideLater: boolean;
  wide: boolean;
  onClose: () => void;
  onAdded: (meal: Meal) => void;
  /** What went wrong, when the answer came after the panel closed. */
  onLateError: (n: PanelNotice) => void;
}) {
  const [context] = useSearchContext();
  const qc = useQueryClient();
  const [slot, setSlot] = useState(firstSlot);
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<RecipePick | null>(null);
  // In a house the people start from who is at the table that day (§3.3): the meal is everyone's.
  const [servings, setServings] = useState(house && tableSize ? tableSize : context.people);
  // In a house the people follow who is at the table until they are changed by hand (§3.3).
  const [servingsTouched, setServingsTouched] = useState(false);
  const follows = house !== null && !!tableSize && !servingsTouched;
  const [text, setText] = useState("");
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [notice, setNotice] = useState<PanelNotice | null>(null);
  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
    return () => void (closed.current = true);
  }, []);
  // Closed before the answer: the page says it, and which place it was about.
  const fail = (sentTo: MealSlot, n: PanelNotice) => (closed.current ? onLateError({ ...n, text: `${SLOT_LABEL[sentTo]}, ${dayLong(date)}: ${n.text}` }) : setNotice(n));
  const [showLeftovers, setShowLeftovers] = useState(false);
  const leftoversId = useId();
  const suggestionsId = useId();
  const searchId = useId();
  const textId = useId();
  const slotName = useId();
  const idem = useIdempotencyKey();
  const { results, options } = useRecipeSearch(house?.id ?? null, q);

  // The share went through but the meal didn't (a full place, say): the notice says the recipe
  // is shared now, since that stays.
  const sharedNow = useRef(false);
  const add = useMutation({
    // The place it was sent for: another one may be picked before the answer.
    onMutate: () => ({ sentTo: slot }),
    mutationFn: async ({ body, share }: { body: Record<string, unknown>; share?: string }) => {
      sharedNow.current = false;
      // Sharing twice changes nothing, so a retry after a network error is safe.
      if (share && house) {
        await api(`/houses/${encodeURIComponent(house.id)}/recipe-shares/${encodeURIComponent(share)}`, { method: "PUT" });
        sharedNow.current = true;
        void qc.invalidateQueries({ queryKey: calendarKeys.shares(house.id) });
      }
      const full = { date, slot, ...body };
      return api<Meal>(`/calendars/${calendarId}/meals`, { method: "POST", body: full, idempotencyKey: idem.keyFor(full) });
    },
    onSuccess: (meal, { share }) => {
      idem.done();
      if (share && house) void qc.invalidateQueries({ queryKey: calendarKeys.shares(house.id) });
      onAdded(meal);
    },
    onError: (err, { body }, sent) => {
      const sentTo = sent?.sentTo ?? slot;
      const shared = sharedNow.current && house ? ` La ricetta ora è condivisa con ${houseLabel(house.name)}.` : "";
      if (err instanceof ApiError && err.status === 404 && house) {
        // Either the recipe isn't shared (any more) or the house is gone: the week asks again, and
        // a house that answers 404 takes the page back to «Mie».
        void qc.invalidateQueries({ queryKey: calendarKeys.shares(house.id) });
        void qc.invalidateQueries({ queryKey: calendarKeys.daysOf(calendarId) });
        fail(sentTo, {
          tone: "error",
          text:
            body.kind === "recipe"
              ? `Non troviamo questa ricetta per ${houseLabel(house.name)}: se è privata, chi l'ha scritta può condividerla con la casa dalla sua pagina.`
              : noticeOf(err).text,
        });
      } else {
        const n = noticeOf(err);
        fail(sentTo, { ...n, text: n.text + shared });
      }
    },
  });

  return (
    <Panel title={places ? `Aggiungi a ${dayLong(date)}` : `Aggiungi ${SLOT_IN_SENTENCE[slot]}, ${dayLong(date)}`} wide={wide} onClose={onClose}>
      {places ? <Segmented wrap name={slotName} label="Pasto" options={places.map((value) => ({ value, label: SLOT_LABEL[value] }))} value={slot} onChange={setSlot} /> : null}
      <Notice notice={notice} />
      <section className={styles.addSection} aria-label="Proposte per questo posto">
        <div className={`${styles.formActions} fill-rows`}>
          <Button variant="secondary" className={`${styles.suggestionsToggle} fill-narrow`} aria-expanded={showSuggestions} aria-controls={suggestionsId} onClick={() => setShowSuggestions((v) => !v)}>
            <Icon as={Sparkles} size={18} />
            <span>Proposte per questo posto</span>
            <Icon as={ChevronDown} size={18} className="disclosure-chevron" />
          </Button>
        </div>
        {showSuggestions ? (
          <div id={suggestionsId}>
            <SlotSuggestions
              key={`${date}:${slot}:`}
              calendarId={calendarId}
              date={date}
              slot={slot}
              busy={add.isPending}
              onPick={(recipe) => add.mutate({ body: { kind: "recipe", recipeId: recipe.id, servings: follows ? null : servings } })}
            />
          </div>
        ) : null}
      </section>
      <section className={styles.addSection} aria-labelledby={`${searchId}-h`}>
        <h3 id={`${searchId}-h`} className={styles.sectionTitle}>
          Una ricetta
        </h3>
        <div className={`${f.field} ${styles.shortField}`}>
          <label htmlFor={searchId} className={f.label}>
            Cerca tra le ricette
          </label>
          <input id={searchId} type="search" className={f.input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Es. carbonara" autoComplete="off" />
        </div>
        {results.data ? (
          options.length === 0 ? (
            <p className={f.hint}>Nessuna ricetta con queste parole.</p>
          ) : (
            <ul className={styles.results} aria-label="Ricette trovate">
              {options.map((r) => (
                <li key={r.id}>
                  <button type="button" className={styles.result} aria-pressed={picked?.id === r.id} onClick={() => setPicked(r)}>
                    {r.title}
                    {r.tag ? <span className={styles.resultTag}>{r.tag}</span> : null}
                  </button>
                </li>
              ))}
            </ul>
          )
        ) : results.isError ? (
          <p className={f.hint}>Non riusciamo a cercare adesso. Riprova tra poco.</p>
        ) : null}
        {picked ? (
          <form
            className={styles.editForm}
            onSubmit={(e) => {
              e.preventDefault();
              add.mutate({ body: { kind: "recipe", recipeId: picked.id, servings: follows ? null : servings }, ...(picked.needsShare ? { share: picked.id } : {}) });
            }}
          >
            <p className={styles.mealName}>{picked.title}</p>
            <Stepper
              label="Persone"
              value={servings}
              min={CALENDAR_LIMITS.servingsMin}
              max={CALENDAR_LIMITS.servingsMax}
              onChange={(v) => {
                setServings(v);
                setServingsTouched(true);
              }}
            />
            {house && tableSize ? (
              <p className={f.hint}>
                {follows ? "Seguono chi è a tavola: se qualcuno non c'è, scendono da sole." : "Restano queste, anche se cambia chi è a tavola."}
              </p>
            ) : null}
            {picked.needsShare && house ? (
              <p className={f.hint}>
                È una tua ricetta privata: per metterla nel calendario di {houseLabel(house.name)} la condividi con la casa. Chi è in casa potrà aprirla, non modificarla; la
                condivisione si toglie dalla pagina della ricetta.
              </p>
            ) : null}
            <div className={`${styles.formActions} fill-rows`}>
              <Button type="submit" disabled={add.isPending}>
                {add.isPending ? "Metto…" : picked.needsShare && house ? `Condividi con ${houseLabel(house.name)} e metti in calendario` : "Metti in calendario"}
              </Button>
            </div>
          </form>
        ) : null}
      </section>

      <section className={styles.addSection} aria-label="Avanzi di un altro pasto">
        <div className={`${styles.formActions} fill-rows`}>
          <Button variant="secondary" className={`${styles.suggestionsToggle} fill-narrow`} aria-expanded={showLeftovers} aria-controls={leftoversId} onClick={() => setShowLeftovers((v) => !v)}>
            <Icon as={Soup} size={18} />
            <span>Avanzi di un altro pasto</span>
            <Icon as={ChevronDown} size={18} className="disclosure-chevron" />
          </Button>
        </div>
        {showLeftovers ? (
          <div id={leftoversId} className={styles.addLeftovers}>
            <AddLeftovers
              calendarId={calendarId}
              houseName={house?.name ?? null}
              place={{ date, slot }}
              people={house && tableSize ? tableSize : context.people}
              busy={add.isPending}
              onAdd={(body) => add.mutate({ body })}
            />
          </div>
        ) : null}
      </section>

      <section className={styles.addSection} aria-labelledby={`${textId}-h`}>
        <h3 id={`${textId}-h`} className={styles.sectionTitle}>
          Voce libera
        </h3>
        <form
          className={styles.inlineForm}
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim()) add.mutate({ body: { kind: "free", text: text.trim() } });
          }}
        >
          <div className={`${f.field} ${styles.shortField}`}>
            <label htmlFor={textId} className={f.label}>
              Cosa mangiate
            </label>
            <input id={textId} className={f.input} value={text} maxLength={CALENDAR_LIMITS.freeText} onChange={(e) => setText(e.target.value)} placeholder="Es. pizza fuori, da mamma" autoComplete="off" />
            <p className={f.hint}>Non è una ricetta: non entra nella spesa.</p>
          </div>
          <div className={`${styles.formActions} fill-rows`}>
            <Button type="submit" variant="secondary" disabled={!text.trim() || add.isPending}>
              Aggiungi
            </Button>
          </div>
        </form>
      </section>

      {canDecideLater ? (
        <section className={styles.addSection} aria-label="Pasto da decidere">
          <p className={f.hint}>{house ? "Non sapete ancora? Metti il pasto e proponete le opzioni." : "Non hai ancora deciso? Metti il pasto e scegli dopo tra più opzioni."}</p>
          <div className={`${styles.formActions} fill-rows`}>
            <Button variant="secondary" disabled={add.isPending} onClick={() => add.mutate({ body: { kind: "undecided", servings: house ? null : context.people } })}>
              Metti un pasto da decidere
            </Button>
          </div>
        </section>
      ) : null}
    </Panel>
  );
}
