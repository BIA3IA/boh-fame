import type { Meal, MealComment, MealCommentList } from "@boh/contracts";
import { CALENDAR_LIMITS, normalizeCommentBody } from "@boh/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type KeyboardEvent, type Ref, useCallback, useEffect, useId, useRef, useState } from "react";
import { Ellipsis, SendHorizontal } from "lucide-react";
import { Button } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { api, ApiError, newIdempotencyKey } from "../../lib/api.ts";
import f from "../forms.module.css";
import { authorLabel } from "../houses/data.ts";
import { Initial } from "./Initial.tsx";
import { editUnsaved, useMealDrafts, withoutEdit } from "./kept-drafts.ts";
import { calendarKeys, commentsQuery, commentTime, systemLine } from "./data.ts";
import styles from "./calendar.module.css";

/**
 * The comments of a house meal, or the private notes on a personal one
 * (docs/algoritmi/calendario.md §7, §13.4; calendario-giornaliero.md §6): a conversation, oldest
 * first, the others' on the left and one's own on the right, each signed with the name in the house
 * and the time; the lines of the system in the middle, in italics. Notes have one writer: no sides.
 * «Modifica» and «Elimina» on one's own, «Togli» on the others' for who manages the house.
 * They are asked for while `active`: always in the panel, with the row open in a card of the day.
 * There they are marked read, for me only, at once; in the panel when the last one is on screen.
 * The new ones keep a plum rule until they close.
 * Text stays text: no links, no formatting. What is half written outlives the panel (`useMealDrafts`).
 */

type Notice = { tone: "success" | "error"; text: string } | null;

function problem(err: unknown): string {
  if (err instanceof ApiError) return err.code === "NETWORK" ? "Non salvato: sei senza rete. Riprova." : err.message;
  return "Non salvato. Riprova tra poco.";
}

/** Beside the title in the panel, under the field in a card of the day. */
export const DIETARY_HINT = "Allergie e cibi che non mangi non scriverli qui: mettili in «A tavola», dove restano privati.";

/** The last ones on screen at first; the new ones always are (§6.1). */
const SHOWN = 10;

export function MealComments({
  meal,
  today,
  active,
  pinned = false,
  hintId,
  newFrom,
  onChanged,
}: {
  meal: Meal;
  today: string;
  active: boolean;
  /** The field stays at the bottom of the panel while the messages scroll. */
  pinned?: boolean;
  /** Where the panel already says `DIETARY_HINT`; without it the field does. */
  hintId?: string;
  /** «Nuovi da qui», for who takes one there. */
  newFrom?: Ref<HTMLParagraphElement>;
  onChanged: () => void;
}) {
  const qc = useQueryClient();
  const list = useQuery({ ...commentsQuery(meal.id), enabled: active });
  const [notice, setNotice] = useState<Notice>(null);
  const [all, setAll] = useState(false);
  const listRef = useRef<HTMLOListElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLFormElement>(null);
  // Sent from the field at the bottom: once in the list, one's own comment is brought on screen.
  const sent = useRef(false);
  // Around the comments or, with none left, what is said in their place: it takes the focus of «Annulla» and stays.
  const talk = useRef<HTMLDivElement>(null);
  const undoButton = useRef<HTMLButtonElement>(null);
  // New when they were shown: the rule stays until the row closes, even once marked read (§13.4).
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  // One's own just deleted, kept in its place with «Annulla» for a few seconds: nothing below moves.
  const [undo, setUndo] = useState<{ comment: MealComment; index: number } | null>(null);
  const [drafts, updateDrafts] = useMealDrafts(meal.id);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: calendarKeys.comments(meal.id) });
    onChanged();
  };

  const data = list.data;
  // An edit of a comment deleted, taken away or too old meanwhile has nowhere to go.
  useEffect(() => {
    if (!data) return;
    const editable = new Set(data.items.filter((c) => c.canEdit).map((c) => c.id));
    updateDrafts((d) => Object.keys(d.edits ?? {}).filter((id) => !editable.has(id)).reduce(withoutEdit, d));
  }, [data, updateDrafts]);
  const unreadIds = (data?.items ?? []).filter((c) => c.unread).map((c) => c.id);
  const lastId = data?.items.at(-1)?.id ?? null;
  const markRead = useMutation({
    mutationFn: (lastCommentId: string) => api(`/meals/${encodeURIComponent(meal.id)}/comments/read`, { method: "PUT", body: { lastCommentId } }),
    // The counters of the week and of the page Casa go down; a personal meal has none.
    onSuccess: () => {
      // Opened again before the list is asked anew, nothing in it is new any more.
      qc.setQueryData<MealCommentList>(calendarKeys.comments(meal.id), (d) => d && { ...d, items: d.items.map((c) => (c.unread ? { ...c, unread: false } : c)) });
      if (meal.houseId) onChanged();
    },
  });
  const writing = !!data?.open && !data.full;
  const unreadKey = unreadIds.join(",");
  useEffect(() => {
    if (!active) return setFresh(new Set());
    if ((!unreadKey && meal.houseId) || !lastId) return;
    setFresh((prev) => new Set([...prev, ...unreadKey.split(",").filter(Boolean)]));
    // Only a new set of unread comments marks again.
    const last = end.current;
    if (!pinned || !last || typeof IntersectionObserver === "undefined") return markRead.mutate(lastId);
    // What is behind the field at the bottom has not been seen: as tall as it is now, it grows with
    // what is written. A closed thread has no field.
    const field = composer.current;
    let height = field?.offsetHeight ?? 0;
    let seen: IntersectionObserver;
    const watch = () => {
      seen = new IntersectionObserver(
        (entries) => {
          if (!entries.some((e) => e.isIntersecting)) return;
          stop();
          markRead.mutate(lastId);
        },
        { rootMargin: `0px 0px -${height}px 0px` },
      );
      seen.observe(last);
    };
    const resized =
      field && typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            if (field.offsetHeight === height) return;
            height = field.offsetHeight;
            seen.disconnect();
            watch();
          })
        : null;
    const stop = () => {
      seen.disconnect();
      resized?.disconnect();
    };
    watch();
    if (field) resized?.observe(field);
    return stop;
  }, [active, unreadKey, lastId, pinned, writing]);

  useEffect(() => {
    if (!sent.current) return;
    sent.current = false;
    end.current?.scrollIntoView?.({ block: "nearest" });
  }, [lastId]);

  useEffect(() => {
    if (!undo) return;
    const t = setTimeout(() => {
      if (undoButton.current && document.activeElement === undoButton.current) talk.current?.focus({ preventScroll: true });
      setUndo(null);
    }, CALENDAR_LIMITS.undoSeconds * 1000);
    return () => clearTimeout(t);
  }, [undo]);

  const restore = useMutation({
    mutationFn: (c: MealComment) => api<MealComment>(`/meal-comments/${encodeURIComponent(c.id)}/restore`, { method: "POST" }),
    onSuccess: () => {
      setUndo(null);
      setNotice(null);
    },
    onError: (err) => {
      setUndo(null);
      setNotice({ tone: "error", text: problem(err) });
    },
    onSettled: refresh,
  });

  const items = data?.items ?? [];
  // The deleted one stays where it was while «Annulla» lasts.
  const shown: Array<{ comment: MealComment; deleted: boolean }> = items.map((comment) => ({ comment, deleted: false }));
  if (undo && !items.some((c) => c.id === undo.comment.id)) shown.splice(Math.min(undo.index, shown.length), 0, { comment: undo.comment, deleted: true });

  const firstNew = shown.findIndex(({ comment }) => fresh.has(comment.id));
  // One being edited when the panel closed is on screen too, however old.
  const firstEdited = shown.findIndex(({ comment }) => editUnsaved(drafts.edits?.[comment.id]));
  // Only ever earlier: a comment arriving while one edits the first on screen doesn't push it out.
  const start = useRef(Number.POSITIVE_INFINITY);
  if (data) start.current = Math.min(start.current, Math.max(0, Math.min(shown.length - SHOWN, ...[firstNew, firstEdited].filter((i) => i >= 0))));
  const from = all || !data ? 0 : start.current;

  // The comment was just taken out: the focus goes to what takes it back, not to the page.
  const undoRef = useCallback((el: HTMLButtonElement | null) => {
    undoButton.current = el;
    el?.focus({ preventScroll: true });
  }, []);

  return (
    <div className={styles.comments} data-tight={pinned || undefined}>
      {notice ? (
        <p className={notice.tone === "error" ? styles.noticeError : styles.notice} role={notice.tone === "error" ? "alert" : "status"}>
          {notice.text}
        </p>
      ) : null}
      <div ref={talk} tabIndex={-1} role="group" aria-label={meal.houseId ? "Conversazione" : "Appunti"} className={`${styles.comments} ${styles.talk}`}>
        {list.isPending ? (
          <p className={f.hint}>Carico i commenti…</p>
        ) : list.isError ? (
          <div className={styles.retry}>
            <p className={f.hint}>Non riusciamo a leggere i commenti adesso.</p>
            <Button variant="secondary" className={styles.rowButton} onClick={() => void list.refetch()}>
              Riprova
            </Button>
          </div>
        ) : shown.length === 0 && !list.data.open ? null : shown.length === 0 ? (
          <p className={f.hint}>{meal.houseId ? "Ancora nessun commento: li leggono solo le persone in casa." : "Ancora nessun commento: quelli che scrivi li leggi solo tu."}</p>
        ) : (
          <>
            {from > 0 ? (
              <Button
                variant="secondary"
                className="fill-narrow"
                onClick={() => {
                  setAll(true);
                  listRef.current?.focus();
                }}
              >
                Mostra tutti i commenti ({shown.length})
              </Button>
            ) : null}
            <ol ref={listRef} tabIndex={-1} className={styles.commentList} aria-label="Commenti">
              {shown.map(({ comment, deleted }, index) =>
                index < from ? null : deleted ? (
                  <li key={comment.id} className={styles.comment} data-side="middle">
                    <p className={styles.commentSystem}>Hai eliminato il tuo commento.</p>
                    <div className={styles.commentActions}>
                      <Button
                        ref={undoRef}
                        variant="secondary"
                        onClick={() => {
                          // The button goes with the answer: the focus waits here, not on the page.
                          talk.current?.focus({ preventScroll: true });
                          restore.mutate(comment);
                        }}
                        disabled={restore.isPending}
                      >
                        Annulla
                      </Button>
                    </div>
                  </li>
                ) : (
                  <CommentRow
                    key={comment.id}
                    comment={comment}
                    today={today}
                    personal={!meal.houseId}
                    fresh={fresh.has(comment.id)}
                    firstNew={index === firstNew && meal.houseId !== null}
                    newFromRef={newFrom}
                    onDeleted={(c) => {
                      setUndo({ comment: c, index });
                      refresh();
                    }}
                    onNotice={setNotice}
                    onChanged={refresh}
                  />
                ),
              )}
            </ol>
            <div ref={end} className={styles.commentEnd} aria-hidden="true" />
          </>
        )}
      </div>
      {data ? (
        <CommentForm
          formRef={composer}
          mealId={meal.id}
          personal={!meal.houseId}
          compact={pinned}
          hintElsewhere={hintId}
          // One field at a time: while editing a comment this one doesn't stay on top of it. With no
          // comments there is nothing to scroll under it: it follows the line that says so.
          pinned={pinned && shown.length > 0 && !Object.keys(drafts.edits ?? {}).length}
          list={data}
          onNotice={setNotice}
          onSent={(ok) => {
            sent.current = ok && pinned;
            refresh();
          }}
        />
      ) : null}
    </div>
  );
}

function CommentRow({
  comment: c,
  today,
  personal,
  fresh,
  firstNew,
  newFromRef,
  onDeleted,
  onNotice,
  onChanged,
}: {
  comment: MealComment;
  today: string;
  personal: boolean;
  fresh: boolean;
  /** The first of the new ones: «Nuovi da qui» goes above it. */
  firstNew: boolean;
  newFromRef: Ref<HTMLParagraphElement> | undefined;
  onDeleted: (c: MealComment) => void;
  onNotice: (n: Notice) => void;
  onChanged: () => void;
}) {
  const [confirmRemove, setConfirmRemove] = useState(false);
  // What one can do to a comment is behind the «…» of its author line, closed: a conversation, not a form.
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const confirmBox = useRef<HTMLDivElement>(null);
  // Where the focus goes next, once what was pressed is gone: the field, the question, or the «…».
  const next = useRef<"field" | "confirm" | "menu" | null>(null);
  const menuId = useId();
  const [drafts, updateDrafts] = useMealDrafts(c.mealId);
  const edit = drafts.edits?.[c.id];
  const editing = edit !== undefined;
  const draft = edit?.text ?? "";
  const setDraft = (text: string) => updateDrafts((d) => ({ ...d, edits: { ...d.edits, [c.id]: { from: d.edits?.[c.id]?.from ?? c.body ?? "", text } } }));
  const stopEditing = () => {
    next.current = "menu";
    updateDrafts((d) => withoutEdit(d, c.id));
  };
  const fieldId = useId();
  useEffect(() => {
    const goes = next.current;
    next.current = null;
    if (goes === "field") textarea.current?.focus();
    else if (goes === "confirm") confirmBox.current?.focus();
    else if (goes === "menu") menuButton.current?.focus({ preventScroll: true });
  }, [editing, confirmRemove]);
  // Taken away from here: the question is gone, the line left in its place says it.
  const takenAway = useRef(false);
  const removedLine = useRef<HTMLLIElement>(null);
  const isRemoved = c.kind === "text" && !!c.removed;
  useEffect(() => {
    if (isRemoved && takenAway.current && document.activeElement === document.body) removedLine.current?.focus({ preventScroll: true });
  }, [isRemoved]);
  const newFrom = firstNew ? <p ref={newFromRef} tabIndex={-1} className={styles.newFrom}>Nuovi da qui</p> : null;
  const time = <time dateTime={c.createdAt}>{commentTime(c.createdAt, today)}</time>;

  const save = useMutation({
    mutationFn: () => api<MealComment>(`/meal-comments/${encodeURIComponent(c.id)}`, { method: "PATCH", body: { expectedVersion: c.version, body: draft } }),
    onSuccess: () => {
      stopEditing();
      onNotice(null);
    },
    onError: (err) => onNotice({ tone: "error", text: err instanceof ApiError && err.code === "VERSION_CONFLICT" ? "Il commento è appena cambiato: lo abbiamo ricaricato." : problem(err) }),
    onSettled: onChanged,
  });
  const remove = useMutation({
    mutationFn: () => api(`/meal-comments/${encodeURIComponent(c.id)}`, { method: "DELETE" }),
    onSuccess: () => {
      onNotice(null);
      if (c.canDelete) onDeleted(c);
      else {
        takenAway.current = true;
        onChanged();
      }
    },
    onError: (err) => {
      onNotice({ tone: "error", text: problem(err) });
      onChanged();
    },
  });

  if (c.kind !== "text") {
    return (
      <li className={styles.comment} data-side="middle" data-fresh={fresh || undefined}>
        {newFrom}
        <p className={styles.commentSystem}>
          {systemLine(c)} <span className={styles.commentTime}>{time}</span>
        </p>
      </li>
    );
  }
  // In a house one's own come with the name in the house: `me` is what tells them.
  const mine = !!c.author?.me;
  const name = mine ? "Tu" : c.author ? authorLabel({ ...c.author, inHouse: c.author.inHouse ?? false }) : "una persona che non è più in casa";
  if (c.removed) {
    return (
      <li ref={removedLine} tabIndex={-1} className={styles.comment} data-side="middle">
        <p className={styles.commentSystem}>
          Commento tolto da {c.removed.by ? authorLabel(c.removed.by) : "una persona che non è più in casa"}. <span className={styles.commentTime}>{time}</span>
        </p>
      </li>
    );
  }
  const normalized = normalizeCommentBody(draft);
  /** Escape closes the actions, not the panel they are in: from the button that opened them too. */
  const closeMenu = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !menuOpen) return;
    e.stopPropagation();
    setMenuOpen(false);
    menuButton.current?.focus({ preventScroll: true });
  };
  return (
    <li className={styles.comment} data-side={personal ? undefined : mine ? "mine" : "theirs"} data-fresh={fresh || undefined}>
      {newFrom}
      <div className={styles.commentText}>
        {personal || mine ? null : <Initial name={c.author?.name ?? null} />}
        <div className={styles.commentMain} data-wide={editing || confirmRemove || undefined}>
          <div className={styles.commentHeadRow}>
            <p className={styles.commentHead}>
              {personal ? null : <span className={styles.commentAuthor}>{name.charAt(0).toUpperCase() + name.slice(1)}</span>} <span className={styles.commentTime}>{time}</span>
              {c.edited ? <span className={styles.commentTime}> · modificato</span> : null}
              {fresh ? <span className="visually-hidden">, nuovo</span> : null}
            </p>
            {!editing && !confirmRemove && (c.canEdit || c.canDelete || c.canRemove) ? (
              <button
                ref={menuButton}
                type="button"
                className={styles.commentMore}
                aria-expanded={menuOpen}
                aria-controls={menuOpen ? menuId : undefined}
                aria-label={`${mine ? "Azioni sul tuo commento" : `Azioni sul commento di ${name}`}, ${commentTime(c.createdAt, today)}`}
                onClick={() => setMenuOpen((v) => !v)}
                onKeyDown={closeMenu}
              >
                <Icon as={Ellipsis} />
              </button>
            ) : null}
          </div>
          {editing ? (
            <form
              className={styles.commentForm}
              onSubmit={(e) => {
                e.preventDefault();
                if (normalized && normalized.length <= CALENDAR_LIMITS.commentLength) save.mutate();
              }}
              noValidate
            >
              <div className={`${f.field} ${styles.commentField}`}>
                <label htmlFor={fieldId} className={f.label}>
                  Modifica il commento
                </label>
                <textarea ref={textarea} id={fieldId} className={`${f.input} ${styles.textarea}`} value={draft} rows={3} maxLength={CALENDAR_LIMITS.commentLength} onChange={(e) => setDraft(e.target.value)} />
                <Counter length={draft.length} />
              </div>
              <div className={`${styles.commentActions} fill-rows`}>
                <Button type="submit" variant="secondary" disabled={!normalized || save.isPending}>
                  {save.isPending ? "Salvo…" : "Salva"}
                </Button>
                <Button variant="secondary" onClick={stopEditing}>
                  Lascia stare
                </Button>
              </div>
            </form>
          ) : (
            <p className={styles.commentBody}>{c.body}</p>
          )}
          {confirmRemove ? (
            <div ref={confirmBox} tabIndex={-1} className={styles.commentConfirm} role="group" aria-label="Togliere il commento">
              <p className={styles.commentSystem}>Togliere il commento di {name}? Al suo posto resta «Commento tolto da te».</p>
              <div className={`${styles.commentActions} fill-rows`}>
                <Button variant="danger" onClick={() => remove.mutate()} disabled={remove.isPending}>
                  Togli
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => {
                    next.current = "menu";
                    setConfirmRemove(false);
                  }}
                >
                  Lascia stare
                </Button>
              </div>
            </div>
          ) : menuOpen && !editing && (c.canEdit || c.canDelete || c.canRemove) ? (
            <div
              id={menuId}
              className={styles.commentActions}
              onKeyDown={closeMenu}
            >
              {c.canEdit ? (
                <Button
                  variant="secondary"
                  className={styles.rowButton}
                  onClick={() => {
                    next.current = "field";
                    setMenuOpen(false);
                    setDraft(c.body ?? "");
                  }}
                >
                  Modifica
                </Button>
              ) : null}
              {c.canDelete ? (
                <Button variant="secondary" className={styles.rowButton} onClick={() => remove.mutate()} disabled={remove.isPending}>
                  Elimina
                </Button>
              ) : null}
              {c.canRemove ? (
                <Button
                  variant="secondary"
                  className={styles.rowButton}
                  onClick={() => {
                    next.current = "confirm";
                    setMenuOpen(false);
                    setConfirmRemove(true);
                  }}
                >
                  Togli
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </li>
  );
}

/** How many characters are left, from 400 on (§13.4). */
function Counter({ length }: { length: number }) {
  if (length < CALENDAR_LIMITS.commentCounterFrom) return null;
  const left = CALENDAR_LIMITS.commentLength - length;
  return (
    <p className={`${f.hint} num`} aria-live="polite">
      {left === 1 ? "1 carattere rimasto" : `${left} caratteri rimasti`}
    </p>
  );
}

function CommentForm({ formRef, mealId, personal, compact, pinned, hintElsewhere, list, onNotice, onSent }: { formRef: Ref<HTMLFormElement>; mealId: string; personal: boolean; compact: boolean; pinned: boolean; hintElsewhere: string | undefined; list: MealCommentList; onNotice: (n: Notice) => void; onSent: (ok: boolean) => void }) {
  const [drafts, updateDrafts] = useMealDrafts(mealId);
  const text = drafts.comment ?? "";
  const field = useRef<HTMLTextAreaElement>(null);
  const fieldId = useId();
  const ownHintId = useId();
  const hintId = hintElsewhere ?? ownHintId;
  const body = normalizeCommentBody(text);
  const send = useMutation({
    // One key per text: a retry after a network error is the same comment, a new text a new one.
    mutationFn: ({ body }: { body: string; written: string }) => {
      const commentKey = drafts.commentKey?.body === body ? drafts.commentKey : { body, key: newIdempotencyKey() };
      updateDrafts((d) => ({ ...d, commentKey }));
      return api<MealComment>(`/meals/${encodeURIComponent(mealId)}/comments`, { method: "POST", body: { body }, idempotencyKey: commentKey.key });
    },
    onSuccess: (_sent, { written }) => {
      // What was written while it was going stays.
      updateDrafts((d) => ({ ...d, commentKey: undefined, comment: d.comment === written ? undefined : d.comment }));
      onNotice(null);
      // «Invia» goes off with the text: the next message starts from the field.
      if (document.activeElement === document.body) field.current?.focus({ preventScroll: true });
    },
    onError: (err) => onNotice({ tone: "error", text: problem(err) }),
    onSettled: (_sent, err) => onSent(!err),
  });

  if (!list.open) return <p className={f.hint}>Non si commenta più: il pasto è di più di una settimana fa.</p>;
  if (list.full) return <p className={f.hint}>Questo pasto ha già {CALENDAR_LIMITS.commentsPerMeal} commenti.</p>;
  return (
    <>
      <form
        ref={formRef}
        className={`${styles.commentForm} ${styles.composer}`}
        data-compact={compact || undefined}
        data-pinned={pinned || undefined}
        onSubmit={(e) => {
          e.preventDefault();
          if (body && body.length <= CALENDAR_LIMITS.commentLength) send.mutate({ body, written: text });
        }}
        noValidate
      >
        <div className={`${f.field} ${styles.commentField}`}>
          {/* In the panel, one line: its words are in the field. */}
          <label htmlFor={fieldId} className={compact ? "visually-hidden" : f.label}>
            Scrivi un commento
          </label>
          <textarea
            ref={field}
            id={fieldId}
            className={`${f.input} ${styles.textarea}`}
            value={text}
            rows={compact ? 1 : 2}
            maxLength={CALENDAR_LIMITS.commentLength}
            aria-describedby={personal ? undefined : hintId}
            placeholder={compact ? "Scrivi un commento" : personal ? "Es. la prossima volta meno sale" : "Es. compro io il pesce"}
            onChange={(e) => updateDrafts((d) => ({ ...d, comment: e.target.value }))}
          />
          <Counter length={text.length} />
        </div>
        {compact ? (
          <button type="submit" className={styles.send} aria-label="Invia" title="Invia" disabled={!body || send.isPending}>
            <Icon as={SendHorizontal} size={22} />
          </button>
        ) : (
          <Button type="submit" variant="accent" disabled={!body || send.isPending}>
            {send.isPending ? "Invio…" : "Invia"}
          </Button>
        )}
      </form>
      {/* Dietary needs belong in the private table fields, never in the conversation. */}
      {personal || hintElsewhere ? null : (
        <p id={hintId} className={f.hint}>
          {DIETARY_HINT}
        </p>
      )}
    </>
  );
}
