import { PERSONAL_WHEEL_MAX, type WheelFillItem, type WheelFillResponse } from "@boh/contracts";
import { pickWheelIndex, zonedDate } from "@boh/domain";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Sparkles, X } from "lucide-react";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { DietaryBadge } from "../../components/dietary/Dietary.tsx";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { Phrase } from "../../components/ui/Logo.tsx";
import { PageHeader } from "../../components/ui/Page.tsx";
import { Loading } from "../../components/ui/Status.tsx";
import { FortuneWheel, WheelSwatch } from "../../components/wheel/FortuneWheel.tsx";
import { api } from "../../lib/api.ts";
import { meQuery, recipeQuery } from "../../lib/queries.ts";
import { useAccount } from "../account/account.ts";
import { usePantryOnPress } from "../houses/data.ts";
import { SignInHint } from "../account/AccountGate.tsx";
import f from "../forms.module.css";
import rooms from "../rooms/rooms.module.css";
import styles from "./PersonalWheel.module.css";
import { cryptoRandom, fillCount, type PersonalWheelEntry, readWheel, sameLabel, WHEEL_LABEL_MAX, wheelStorageKey, writeWheel } from "./storage.ts";

const newId = () => crypto.randomUUID();

/** Sorprendimi's reason, lower-cased as a note; «da controllare» for the allergies comes first. */
function noteOf(item: WheelFillItem): string | undefined {
  if (item.dietary?.status === "unverified") return "da controllare";
  return item.reason ? item.reason.charAt(0).toLocaleLowerCase("it") + item.reason.slice(1) : undefined;
}

const toEntry = (item: WheelFillItem): PersonalWheelEntry => ({
  id: newId(),
  label: item.title,
  recipe: { id: item.recipeId, slug: item.slug },
  note: noteOf(item),
  ...(item.onlyToday && item.dietary?.status !== "unverified" ? { noteDay: zonedDate(new Date()) } : {}),
});

type Spin = { id: number; index: number };

/**
 * «Boh, sceglie la ruota»: a wheel for one person. The entries are typed by hand (a
 * dish, a takeaway, anything) or filled with recipes that might suit them, and stay
 * in this browser. The draw happens here, not on the server: nobody else watches.
 */
export function PersonalWheelPage() {
  const me = useQuery(meQuery);
  // Until we know who is here, the wheel is not read: a guest's wheel must not flash for an
  // account, nor be written under the wrong key. Signing in or out remounts it on its own key.
  if (me.isPending) return <Loading />;
  const storageKey = wheelStorageKey(me.data && me.data.kind !== "guest" ? me.data.principalId : null);
  return <PersonalWheel key={storageKey} storageKey={storageKey} />;
}

function PersonalWheel({ storageKey }: { storageKey: string }) {
  const account = useAccount();
  const pantryNow = usePantryOnPress();
  const [entries, setEntries] = useState<PersonalWheelEntry[]>(() => readWheel(storageKey));
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [spin, setSpin] = useState<Spin | null>(null);
  const [settled, setSettled] = useState<number | null>(null);
  const [fillNote, setFillNote] = useState<string | null>(null);
  const inputId = useId();

  useEffect(() => writeWheel(storageKey, entries), [storageKey, entries]);

  // After ✕ the row and its button are gone: focus goes to the next row's ✕ (the previous one
  // for the last row), or to the list's heading when the wheel is empty.
  const focusAfterRemove = useRef<{ next: string | null } | null>(null);
  useEffect(() => {
    const target = focusAfterRemove.current;
    if (!target) return;
    focusAfterRemove.current = null;
    const next = target.next ? document.querySelector<HTMLElement>(`[data-entry="${target.next}"] button`) : null;
    (next ?? document.getElementById("personal-entries-title"))?.focus();
  }, [entries]);

  const full = entries.length >= PERSONAL_WHEEL_MAX;
  const turning = spin !== null && settled !== spin.id;
  const winner = spin && settled === spin.id ? (entries[spin.index] ?? null) : null;
  // The notes were written at fill time: a recipe that won is checked again against today's
  // allergies (signed in after filling, or a new allergy since), and says so if it contains one.
  const winnerRecipe = useQuery({ ...recipeQuery(winner?.recipe?.id ?? "none"), enabled: account.status === "signed-in" && Boolean(winner?.recipe), retry: false });

  /** Any change to the slices makes the last result stale. */
  const change = (next: PersonalWheelEntry[]) => {
    setEntries(next);
    setSpin(null);
    setSettled(null);
    setFillNote(null);
  };

  const add = (e: FormEvent) => {
    e.preventDefault();
    const label = text.trim();
    if (!label) return;
    if (entries.some((x) => sameLabel(x.label, label))) {
      setError(`«${label}» è già sulla ruota.`);
      return;
    }
    if (full || busy) return;
    change([...entries, { id: newId(), label }]);
    setText("");
    setError(null);
  };

  const fill = useMutation({
    mutationFn: async () => {
      const pantry = await pantryNow();
      return api<WheelFillResponse>("/wheel-fill", {
        method: "POST",
        body: { count: fillCount(entries.length), exclude: entries.flatMap((e) => (e.recipe ? [e.recipe.id] : [])), ...(pantry ? { pantryId: pantry.id } : {}) },
      });
    },
    onSuccess: (res) => {
      const fresh = res.items.filter((i) => !entries.some((e) => e.recipe?.id === i.recipeId || sameLabel(e.label, i.title))).map(toEntry);
      change([...entries, ...fresh].slice(0, PERSONAL_WHEEL_MAX));
      setFillNote(
        fresh.length === 0
          ? "Non abbiamo altre ricette da proporti: scrivine tu qualcuna."
          : fresh.length === 1
            ? "Aggiunta una ricetta."
            : `Aggiunte ${fresh.length} ricette.`,
      );
    },
  });

  // While the wheel turns or a fill is on its way, the slices stay as they are.
  const busy = turning || fill.isPending;

  const doSpin = () => {
    if (entries.length < 2 || busy) return;
    setSpin({ id: (spin?.id ?? 0) + 1, index: pickWheelIndex(entries.length, cryptoRandom) });
  };

  return (
    <>
      <PageHeader title="Boh, sceglie la ruota" lead="Scrivi le idee e gira. Se non ti viene niente, la riempiamo noi." />
      <div className={styles.layout}>
        <div className={styles.main}>
          <section className={rooms.wheelStage} aria-labelledby="personal-wheel-title">
            <h2 id="personal-wheel-title" className="visually-hidden">
              La tua ruota
            </h2>
            {entries.length === 0 ? <p className={rooms.wheelEmpty}>La ruota è vuota: scrivi la prima idea o riempila.</p> : null}
            <FortuneWheel
              entries={entries.map((e) => ({ id: e.id, label: e.label, detail: e.note }))}
              winnerIndex={spin?.index ?? null}
              spinId={spin?.id}
              onSettled={() => setSettled(spin?.id ?? null)}
              label="La tua ruota"
              legend={false}
            />
            <div className={rooms.spinBar}>
              <Button size="large" variant="accent" className={`${styles.spinButton} fill-narrow`} onClick={doSpin} disabled={entries.length < 2 || busy}>
                {turning ? "La ruota gira…" : winner ? "Rigira" : "Gira la ruota"}
              </Button>
              {entries.length < 2 ? <p className={f.hint}>Servono almeno due idee per girare.</p> : null}
            </div>
          </section>

          {winner ? (
            <section className={`${rooms.winner} brand-surface`} aria-labelledby="personal-winner-title">
              <div className={rooms.winnerBody}>
                <p className={rooms.kicker}>Ha deciso la ruota</p>
                <h2 id="personal-winner-title" className={rooms.winnerTitle}>
                  {winner.label}
                </h2>
                {winner.note ? <p className={rooms.tileMeta}>{winner.note}</p> : null}
                {winner.recipe ? <DietaryBadge check={winnerRecipe.data?.dietary ?? null} /> : null}
                {winner.recipe ? (
                  <div className={rooms.inline}>
                    <ButtonLink to={`/ricette/${winner.recipe.id}/${winner.recipe.slug}`}>Apri la ricetta</ButtonLink>
                  </div>
                ) : null}
              </div>
            </section>
          ) : null}
        </div>

        <section className={rooms.panel} aria-labelledby="personal-entries-title">
          <h2 id="personal-entries-title" className={rooms.panelTitle} tabIndex={-1}>
            Sulla ruota <span className={rooms.muted}>{entries.length} di {PERSONAL_WHEEL_MAX}</span>
          </h2>
          <form onSubmit={add} className={styles.addForm} noValidate>
            <div className={f.field}>
              <label className={f.label} htmlFor={inputId}>
                Un'idea
              </label>
              <input
                id={inputId}
                className={f.input}
                value={text}
                maxLength={WHEEL_LABEL_MAX}
                disabled={full}
                onChange={(e) => {
                  setText(e.target.value);
                  setError(null);
                }}
                placeholder="Kebab, avanzi…"
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? `${inputId}-error` : undefined}
              />
            </div>
            <Button type="submit" variant="secondary" disabled={!text.trim() || full || busy}>
              Aggiungi
            </Button>
          </form>
          {error ? (
            <p id={`${inputId}-error`} className={f.error} role="alert">
              {error}
            </p>
          ) : null}
          {full ? <p className={f.hint}>La ruota è piena: togli qualcosa per aggiungere altro.</p> : null}

          {entries.length > 0 ? (
            <ul className={styles.entries} aria-label="Piatti sulla ruota">
              {entries.map((e, i) => (
                <li key={e.id} className={styles.entry} data-entry={e.id} data-winner={winner?.id === e.id || undefined}>
                  <WheelSwatch index={i} count={entries.length} />
                  <span className={styles.entryBody}>
                    <span className={styles.entryLabel}>{e.label}</span>
                    {e.note ? <span className={styles.entryNote}>{e.note}</span> : null}
                  </span>
                  <button
                    type="button"
                    className={styles.remove}
                    onClick={() => {
                      if (busy) return;
                      focusAfterRemove.current = { next: (entries[i + 1] ?? entries[i - 1])?.id ?? null };
                      change(entries.filter((x) => x.id !== e.id));
                    }}
                    // aria-disabled, not disabled: a focused ✕ keeps focus while the wheel turns.
                    aria-disabled={busy || undefined}
                    aria-label={`Togli «${e.label}» dalla ruota`}
                  >
                    <Icon as={X} size={18} />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}

          <div className={`${styles.actions} fill-rows`}>
            <Button variant="secondary" onClick={() => fill.mutate()} disabled={full || busy}>
              <Icon as={Sparkles} size={18} />
              {fill.isPending ? "Cerco…" : <Phrase text="Non lo so, riempila tu" />}
            </Button>
            {entries.length > 0 ? (
              <Button
                variant="quiet"
                onClick={() => {
                  // The button goes away with the slices: focus to the list's heading.
                  focusAfterRemove.current = { next: null };
                  change([]);
                }}
                disabled={busy}
              >
                Svuota la ruota
              </Button>
            ) : null}
          </div>
          <p className={f.hint} aria-live="polite">
            {fill.error ? <span className={f.error}>{(fill.error as Error).message}</span> : fillNote}
          </p>
          {account.status === "signed-in" ? (
            <p className={f.hint}>La riempiamo dai tuoi gusti: mai quello che non mangi o non rifaresti, e per ultimi i piatti cucinati negli ultimi giorni.</p>
          ) : (
            <SignInHint>Con un account la riempiamo come «Non lo so, sorprendimi», dai tuoi gusti: saltiamo le tue allergie e lasciamo per ultimi i piatti appena cucinati. La ruota resta comunque in questo browser.</SignInHint>
          )}
        </section>
      </div>
    </>
  );
}
