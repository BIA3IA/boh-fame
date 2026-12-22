import type { RecipeList, RoomView, WheelDraw, WheelEntryView, WheelPickPut } from "@boh/contracts";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { type CSSProperties, type FormEvent, useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { FortuneWheel, type WheelEntry } from "../../components/wheel/FortuneWheel.tsx";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { api } from "../../lib/api.ts";
import { useDebounced } from "../../lib/hooks.ts";
import f from "../forms.module.css";
import { useConfirm, useRoomAction } from "./hooks.ts";
import { recipeHref } from "./RecipeThumb.tsx";
import styles from "./rooms.module.css";

const toWheel = (entries: WheelEntryView[]): WheelEntry[] =>
  entries.map((e, i) => ({ id: `${e.memberId ?? "x"}-${i}`, label: e.title, detail: `scelto da ${e.memberName}` }));

const timeLabel = (iso: string) => new Intl.DateTimeFormat("it-IT", { hour: "2-digit", minute: "2-digit" }).format(new Date(iso));

/** Each member puts exactly one dish on the wheel: a recipe or a few words. */
function MyPick({ room }: { room: RoomView }) {
  const mine = room.wheel.picks.find((p) => p.isMine) ?? null;
  const [editing, setEditing] = useState(mine === null);
  const [kind, setKind] = useState<"recipe" | "text">("recipe");
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  const query = useDebounced(q.trim(), 300);
  const ids = { q: useId(), text: useId() };
  const tabName = useId();
  const search = useQuery({
    queryKey: ["recipes", "list", `q=${query}`],
    queryFn: ({ signal }) => api<RecipeList>(`/recipes?q=${encodeURIComponent(query)}`, { signal }),
    enabled: kind === "recipe" && query.length >= 2,
    placeholderData: keepPreviousData,
  });
  const put = useRoomAction(room.id, (body: WheelPickPut) => api<RoomView>(`/rooms/${room.id}/wheel/pick`, { method: "PUT", body }), () => {
    setEditing(false);
    setText("");
    setQ("");
  });
  const remove = useRoomAction(room.id, () => api<RoomView>(`/rooms/${room.id}/wheel/pick`, { method: "DELETE" }), () => setEditing(true));
  const hadPick = useRef(mine !== null);
  useEffect(() => {
    // Picked from another tab: show it instead of the empty form.
    if (mine && !hadPick.current) setEditing(false);
    hadPick.current = mine !== null;
  }, [mine]);

  if (mine && !editing)
    return (
      <div className={styles.myPick}>
        <p className={styles.kicker}>Il tuo piatto</p>
        <p className={styles.myPickTitle}>{mine.title}</p>
        <div className="fill-rows" style={{ "--side-by-side": "18rem" } as CSSProperties}>
          <Button variant="secondary" onClick={() => setEditing(true)}>
            Cambia
          </Button>
          <Button variant="quiet" onClick={() => remove.mutate(undefined)} disabled={remove.isPending}>
            Toglilo dalla ruota
          </Button>
        </div>
      </div>
    );

  const shared = room.sharedRecipes.filter((r) => !query || r.title.toLowerCase().includes(query.toLowerCase()));
  const results = query.length >= 2 ? (search.data?.items ?? []).slice(0, 6) : [];
  const submitText = (e: FormEvent) => {
    e.preventDefault();
    if (text.trim()) put.mutate({ kind: "text", title: text.trim() });
  };

  return (
    <div className={styles.myPick}>
      <p className={styles.kicker}>{mine ? "Cambia il tuo piatto" : "Metti il tuo piatto sulla ruota"}</p>
      <div className={styles.segmented} role="radiogroup" aria-label="Che cosa proponi">
        <label className={styles.segment}>
          <input type="radio" name={tabName} checked={kind === "recipe"} onChange={() => setKind("recipe")} />
          <span>Una ricetta</span>
        </label>
        <label className={styles.segment}>
          <input type="radio" name={tabName} checked={kind === "text"} onChange={() => setKind("text")} />
          <span>Lo scrivo io</span>
        </label>
      </div>
      {kind === "recipe" ? (
        <>
          <div className={`${f.field} ${styles.field}`}>
            <label className={f.label} htmlFor={ids.q}>
              Cerca tra le ricette
            </label>
            <input id={ids.q} type="search" className={f.input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="pizza, risotto, tiramisù…" />
          </div>
          <ul className={styles.plainList} aria-label="Ricette trovate" aria-busy={search.isFetching}>
            {[...results.map((r) => ({ id: r.id, title: r.title, hint: r.isOwn ? "tua" : null })), ...shared.map((r) => ({ id: r.recipeId!, title: r.title, hint: "condivisa nella stanza" }))]
              .filter((r, i, all) => all.findIndex((x) => x.id === r.id) === i)
              .map((r) => (
                <li key={r.id}>
                  <button type="button" className={styles.resultButton} onClick={() => put.mutate({ kind: "recipe", recipeId: r.id })} disabled={put.isPending}>
                    <span>{r.title}</span>
                    {r.hint ? <span className={styles.muted}>{r.hint}</span> : null}
                    <span className={styles.pickMark} aria-hidden="true">
                      +
                    </span>
                  </button>
                </li>
              ))}
          </ul>
          {query.length >= 2 && search.data && results.length === 0 ? <p className={f.hint}>Nessuna ricetta trovata: prova a scriverlo tu.</p> : null}
        </>
      ) : (
        <form onSubmit={submitText} className={styles.inline} noValidate>
          <div className={`${f.field} ${styles.field}`}>
            <label className={f.label} htmlFor={ids.text}>
              Il piatto
            </label>
            <input id={ids.text} className={f.input} value={text} maxLength={80} onChange={(e) => setText(e.target.value)} placeholder="Sushi da asporto" />
          </div>
          <Button type="submit" disabled={!text.trim() || put.isPending}>
            Metti sulla ruota
          </Button>
        </form>
      )}
      {put.error || remove.error ? <p className={f.error}>{((put.error ?? remove.error) as Error).message}</p> : null}
      {mine ? (
        <div>
          <Button variant="quiet" onClick={() => setEditing(false)} className="fill-narrow">
            Lascia «{mine.title}»
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function Winner({ room, draw }: { room: RoomView; draw: WheelDraw }) {
  const w = draw.entries[draw.winnerIndex]!;
  const isHost = room.me.role === "host";
  const open = room.state !== "closed" && room.state !== "expired";
  const href = w.kind === "recipe" ? recipeHref(room.id, w) : null;
  const inList = room.list?.recipeTitles.includes(w.title) ?? false;
  const add = useRoomAction(room.id, () => api<RoomView>(`/rooms/${room.id}/list/recipes`, { method: "POST", body: { drawId: draw.id } }));
  return (
    <section className={`${styles.winner} brand-surface`} aria-labelledby="winner-title">
      <div className={styles.winnerBody}>
        <p className={styles.kicker}>Ha deciso la ruota</p>
        <h2 id="winner-title" className={styles.winnerTitle}>
          {w.title}
        </h2>
        <p className={styles.tileMeta}>proposto da {w.memberName}</p>
        <div className={styles.inline}>
          {href ? <ButtonLink to={href}>Apri la ricetta</ButtonLink> : null}
          {isHost && open && w.kind === "recipe" && !inList ? (
            <Button variant={href ? "secondary" : "primary"} onClick={() => add.mutate(undefined)} disabled={add.isPending}>
              {add.isPending ? "Aggiungo…" : "Aggiungi alla lista"}
            </Button>
          ) : null}
          {room.list && (inList || !isHost) ? (
            <ButtonLink to={`/gruppi/${room.id}/lista`} variant="secondary">
              Apri la lista
            </ButtonLink>
          ) : null}
        </div>
        {w.kind === "text" ? <p className={f.hint}>È un piatto scritto a mano: niente ricetta né lista automatica.</p> : null}
        {add.error ? <p className={f.error}>{(add.error as Error).message}</p> : null}
      </div>
    </section>
  );
}

export function WheelPanel({ room }: { room: RoomView }) {
  const isHost = room.me.role === "host";
  const open = room.state !== "closed" && room.state !== "expired";
  const draws = room.wheel.draws;
  // Newest first (the server keeps the last 20 visible).
  const latest = draws[0] ?? null;
  // A draw that already existed when this page opened lands at once: late
  // arrivals see the same result without a show (spec: same wheel for all).
  const firstSeen = useRef<string | null | undefined>(undefined);
  if (firstSeen.current === undefined) firstSeen.current = latest?.id ?? null;
  const [settledId, setSettledId] = useState<string | null>(null);
  const [asking, ask, cancel] = useConfirm();
  const spin = useRoomAction(room.id, () => api<RoomView>(`/rooms/${room.id}/wheel/draws`, { method: "POST", body: { expectedDraws: draws.length } }), cancel);

  const picks = room.wheel.picks;
  const missing = room.members.filter((m) => !picks.some((p) => p.memberId === m.id));
  const entries = latest ? toWheel(latest.entries) : toWheel(picks);
  // The latest result joins the history only once the wheel has stopped: no spoilers.
  const history = latest && settledId === latest.id ? draws : draws.slice(1);
  // While this browser's wheel is still turning, no re-spin and no spoiler on the button.
  const turning = latest !== null && settledId !== latest.id;
  const tryspin = () => (missing.length > 0 ? ask() : spin.mutate(undefined));

  return (
    <>
      <section className={styles.wheelStage} aria-labelledby="wheel-title">
        <h2 id="wheel-title" className="visually-hidden">
          Ruota della fortuna
        </h2>
        {entries.length === 0 ? (
          <p className={styles.wheelEmpty}>La ruota è vuota: aggiungi il primo piatto.</p>
        ) : null}
        <FortuneWheel
          entries={entries}
          winnerIndex={latest ? latest.winnerIndex : null}
          spinId={latest?.id}
          instant={latest !== null && latest.id === firstSeen.current}
          onSettled={() => setSettledId(latest?.id ?? null)}
          label={latest ? `Ruota della fortuna, giro ${latest.seq}` : "Ruota della fortuna"}
        />
        {open ? (
          isHost ? (
            <div className={styles.spinBar}>
              {asking ? (
                <div className={styles.confirmBox} role="group" aria-label="Conferma">
                  <p>
                    Manca il piatto di {missing.map((m) => m.displayName).join(", ")}. Giriamo lo stesso?
                  </p>
                  <div className={styles.inline}>
                    <Button onClick={() => spin.mutate(undefined)} disabled={spin.isPending}>
                      Sì, gira
                    </Button>
                    <Button variant="secondary" onClick={cancel}>
                      Aspettiamo
                    </Button>
                  </div>
                </div>
              ) : (
                <Button size="large" className={`${styles.spinButton} fill-narrow`} onClick={tryspin} disabled={picks.length < 2 || spin.isPending || turning}>
                  {spin.isPending || turning ? "La ruota gira…" : latest ? "Rigira" : "Gira la ruota"}
                </Button>
              )}
              {picks.length < 2 ? <p className={f.hint}>Servono almeno due piatti per girare.</p> : null}
              {spin.error ? <p className={f.error}>{(spin.error as Error).message}</p> : null}
            </div>
          ) : (
            <p className={styles.spinHint}>{latest ? "Solo chi ha creato la stanza può rigirare." : "Quando ci siete tutti, chi ha creato la stanza gira la ruota."}</p>
          )
        ) : null}
      </section>

      {latest && settledId === latest.id ? <Winner room={room} draw={latest} /> : null}

      <section className={styles.panel} aria-labelledby="picks-title">
        <h2 id="picks-title" className={styles.panelTitle}>
          {latest ? "Le proposte per il prossimo giro" : "Le proposte"}
        </h2>
        <ul className={styles.picks}>
          {picks.map((p) => (
            <li key={p.memberId} className={styles.pick} data-mine={p.isMine ? "true" : undefined}>
              <span className={styles.pickWho}>{p.isMine ? "Tu" : p.memberName}</span>
              <span className={styles.pickWhat}>
                {p.recipeVersionId && recipeHref(room.id, p) ? <Link to={recipeHref(room.id, p)!}>{p.title}</Link> : p.title}
              </span>
            </li>
          ))}
          {missing.map((m) => (
            <li key={m.id} className={styles.pick} data-missing="true">
              <span className={styles.pickWho}>{m.isMe ? "Tu" : m.displayName}</span>
              <span className={styles.pickWhat}>sta scegliendo…</span>
            </li>
          ))}
        </ul>
        {open ? <MyPick room={room} /> : null}
      </section>

      {history.length > 0 ? (
        <section className={styles.panel} aria-labelledby="history-title">
          <h2 id="history-title" className={styles.panelTitle}>
            I giri
          </h2>
          <ul className={styles.history}>
            {history.map((d) => (
              <li key={d.id}>
                <strong>{d.entries[d.winnerIndex]?.title}</strong>{" "}
                <span className={styles.muted}>
                  · giro {d.seq} tra {d.entries.length} piatti · {timeLabel(d.createdAt)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}
