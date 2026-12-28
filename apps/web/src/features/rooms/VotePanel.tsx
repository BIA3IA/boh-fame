import {
  type OutcomeKind,
  OUTCOME_LABELS,
  type QuoteChangedDetails,
  type RoomRecipeCard,
  type RoomView,
  type RoundCandidate,
  type SuggestionsResponse,
  VOTE_LABELS,
  type VoteValue,
} from "@boh/contracts";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type CSSProperties, useEffect, useId, useRef, useState } from "react";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { useDebounced } from "../../lib/hooks.ts";
import { DOT } from "../../lib/text.ts";
import f from "../forms.module.css";
import { euro } from "../pricing/format.ts";
import { roomKeys } from "./data.ts";
import { useRoomAction, withRoomVersion } from "./hooks.ts";
import { priceLabel } from "./price.ts";
import { recipeHref, RecipeTile, Thumb, recipeMeta } from "./RecipeThumb.tsx";
import styles from "./rooms.module.css";

const VALUES: VoteValue[] = ["yes", "maybe", "no"];

const OUTCOME_TONE: Record<OutcomeKind, string> = {
  unanimous: "good",
  compromise: "ok",
  shared_indecision: "meh",
  not_shared: "bad",
  pending: "wait",
};

// ---------------------------------------------------------------------------
// Picking the candidates (host)
// ---------------------------------------------------------------------------

type Pickable = RoomRecipeCard & { note?: string | null; price?: string | null };

function CandidatePicker({ room, onCancel }: { room: RoomView; onCancel?: () => void }) {
  const [text, setText] = useState("");
  const q = useDebounced(text.trim(), 300);
  const [picked, setPicked] = useState<Map<string, Pickable>>(new Map());
  const searchId = useId();
  const suggestions = useQuery({
    queryKey: ["rooms", room.id, "suggestions", q, room.version],
    queryFn: ({ signal }) => api<SuggestionsResponse>(`/rooms/${room.id}/suggestions`, { method: "POST", body: { query: q }, signal }),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });
  const start = useRoomAction(room.id, (recipeIds: string[]) =>
    withRoomVersion(room.version, (expectedVersion) => api<RoomView>(`/rooms/${room.id}/rounds`, { method: "POST", body: { expectedVersion, recipeIds } })),
  );
  const toggle = (card: Pickable) => {
    if (!card.recipeId) return;
    const next = new Map(picked);
    if (next.has(card.recipeId)) next.delete(card.recipeId);
    else if (next.size < 12) next.set(card.recipeId, card);
    setPicked(next);
  };
  const items: Pickable[] = (suggestions.data?.items ?? []).map((s) => ({
    ...s,
    note: s.compatibility.status === "unverified" ? `Da verificare: ${s.compatibility.notes.join(" ")}` : null,
    price: s.estimateCents !== null ? `${euro(s.estimateCents)} di spesa` : room.settings.storeName ? "prezzi non noti" : null,
  }));
  const shared = room.sharedRecipes.filter((r) => !items.some((i) => i.recipeId === r.recipeId));
  const n = picked.size;

  // A render helper, not a component: a component defined here would remount on every toggle and drop the focus.
  const option = (card: Pickable) => {
    const on = card.recipeId ? picked.has(card.recipeId) : false;
    return (
      <li key={card.recipeVersionId}>
        <button type="button" className={styles.pickCard} aria-pressed={on} onClick={() => toggle(card)} disabled={!on && n >= 12}>
          <Thumb card={card} size="s" />
          <span className={styles.pickBody}>
            <span className={styles.pickTitle}>{card.title}</span>
            <span className={styles.tileMeta}>
              {recipeMeta(card)}
              {card.price ? ` · ${card.price}` : ""}
            </span>
            {card.note ? <span className={styles.pickNote}>{card.note}</span> : null}
          </span>
          <span className={styles.pickMark} aria-hidden="true">
            {on ? "✓" : "+"}
          </span>
        </button>
      </li>
    );
  };

  return (
    <section className={styles.panel} aria-labelledby="pick-title">
      <h2 id="pick-title" className={styles.panelTitle}>
        Cosa mettiamo ai voti?
      </h2>
      <p className={f.hint}>
        Ti proponiamo ricette adatte a tutti, con quello che avete in casa e {room.settings.storeName ? `i prezzi di ${room.settings.storeName}` : "senza prezzi (scegli un negozio nelle impostazioni)"}. Scegline da 3 a 12.
      </p>
      <div className={`${f.field} ${styles.field}`}>
        <label className={f.label} htmlFor={searchId}>
          Cerca una ricetta
        </label>
        <input id={searchId} type="search" className={f.input} value={text} onChange={(e) => setText(e.target.value)} placeholder="carbonara, zuppa, torta…" />
      </div>
      {suggestions.error ? <p className={f.error}>{(suggestions.error as Error).message}</p> : null}
      {suggestions.isPending ? <p className={f.hint}>Cerchiamo…</p> : null}
      {suggestions.data && items.length === 0 ? <p className={f.hint}>Nessuna ricetta trovata con queste impostazioni.</p> : null}
      <ul className={styles.pickGrid} aria-label="Ricette proposte" aria-busy={suggestions.isFetching}>
        {items.map(option)}
      </ul>
      {suggestions.data?.incompatibleCount ? (
        <p className={f.hint}>
          {suggestions.data.incompatibleCount === 1 ? "1 ricetta nascosta" : `${suggestions.data.incompatibleCount} ricette nascoste`} perché qualcuno a tavola non può mangiarla.
        </p>
      ) : null}
      {shared.length > 0 ? (
        <>
          <h3 className={styles.subTitle}>Condivise nella stanza</h3>
          <ul className={styles.pickGrid}>
            {shared.map(option)}
          </ul>
        </>
      ) : null}
      <div className={styles.stickyBar}>
        <p className={styles.stickyText} aria-live="polite">
          {n === 0 ? "Nessuna ricetta scelta" : n === 1 ? "1 ricetta scelta" : `${n} ricette scelte`}
          {n > 0 && n < 3 ? <span className={styles.warnInline}>{DOT}meglio almeno 3</span> : null}
        </p>
        <div className={styles.inline}>
          {onCancel ? (
            <Button variant="secondary" onClick={onCancel}>
              Annulla
            </Button>
          ) : null}
          <Button onClick={() => start.mutate([...picked.keys()])} disabled={n === 0 || start.isPending}>
            {start.isPending ? "Prepariamo il voto…" : "Avvia il voto"}
          </Button>
        </div>
      </div>
      {start.error ? (
        <p className={f.error} role="alert">
          {(start.error as Error).message}
        </p>
      ) : null}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Voting
// ---------------------------------------------------------------------------

function Ballot({ room, candidate }: { room: RoomView; candidate: RoundCandidate }) {
  const qc = useQueryClient();
  const name = useId();
  const [pending, setPending] = useState<VoteValue | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The radios stay usable while a vote is saved (disabling them would drop the focus): a choice
  // made meanwhile waits for the save in flight, then goes with the new version. Last one wins.
  const wanted = useRef<VoteValue | null>(null);
  const sending = useRef(false);
  const vote = useMutation({
    mutationFn: ({ value, version }: { value: VoteValue; version: number }) =>
      api<{ value: VoteValue; version: number }>(`/rounds/${room.round!.id}/votes/${candidate.id}`, {
        method: "PUT",
        body: { value, expectedVoteVersion: version },
      }),
    onSuccess: (out) => {
      qc.setQueryData<RoomView>(roomKeys.one(room.id), (old) =>
        old?.round
          ? { ...old, round: { ...old.round, candidates: old.round.candidates.map((c) => (c.id === candidate.id ? { ...c, myVote: { value: out.value, version: out.version } } : c)) } }
          : old,
      );
      void qc.invalidateQueries({ queryKey: roomKeys.one(room.id) });
    },
    onError: (err) => {
      setError(
        err instanceof ApiError && err.status === 409 && err.code === "VERSION_CONFLICT"
          ? "Avevi già cambiato questo voto da un'altra finestra: ecco quello salvato. Se vuoi, cambialo di nuovo."
          : (err as Error).message,
      );
      void qc.invalidateQueries({ queryKey: roomKeys.one(room.id) });
    },
  });
  const choose = async (v: VoteValue) => {
    setError(null);
    setPending(v);
    wanted.current = v;
    if (sending.current) return;
    sending.current = true;
    let version = candidate.myVote?.version ?? 0;
    let saved = candidate.myVote?.value ?? null;
    try {
      while (wanted.current !== null) {
        const value = wanted.current;
        wanted.current = null;
        if (value === saved) continue;
        const out = await vote.mutateAsync({ value, version });
        version = out.version;
        saved = out.value;
      }
    } catch {
      // The error is shown by onError; what was waiting is dropped with it.
      wanted.current = null;
    } finally {
      sending.current = false;
      setPending(null);
    }
  };
  const current = pending ?? candidate.myVote?.value ?? null;
  const href = recipeHref(room.id, candidate);
  return (
    <li className={styles.ballot} data-voted={candidate.myVote ? "true" : undefined}>
      <RecipeTile card={candidate}>
        {priceLabel(candidate.estimate) ? <p className={styles.tileMeta}>{priceLabel(candidate.estimate)}</p> : null}
        {candidate.compatibility.status === "unverified" ? <p className={styles.pickNote}>Da verificare: {candidate.compatibility.notes.join(" ")}</p> : null}
      </RecipeTile>
      {href ? (
        <ButtonLink to={href} variant="quiet">
          Leggi la ricetta
        </ButtonLink>
      ) : null}
      <fieldset className={styles.voteGroup} aria-busy={vote.isPending}>
        <legend className="visually-hidden">Il tuo voto per {candidate.title}</legend>
        {VALUES.map((v) => (
          <label key={v} className={styles.voteOption} data-value={v}>
            <input
              type="radio"
              name={name}
              value={v}
              checked={current === v}
              onChange={() => void choose(v)}
            />
            <span>{VOTE_LABELS[v]}</span>
          </label>
        ))}
      </fieldset>
      <p className={styles.ballotState} aria-live="polite">
        {vote.isPending ? "Salvo il voto…" : candidate.myVote ? "Voto salvato" : "Non hai ancora votato"}
      </p>
      {error ? (
        <p className={f.error} role="alert">
          {error}
        </p>
      ) : null}
    </li>
  );
}

function Progress({ room }: { room: RoomView }) {
  const round = room.round!;
  const done = round.progress.filter((p) => p.voted === p.total).length;
  return (
    <div className={styles.progressBox}>
      <p className={styles.progressHead}>
        <strong>
          {done} su {round.progress.length}
        </strong>{" "}
        hanno finito di votare
      </p>
      <ul className={styles.progressList} aria-label="A che punto sono">
        {round.progress.map((p) => (
          <li key={p.memberId} data-done={p.voted === p.total ? "true" : undefined}>
            <span aria-hidden="true">{p.voted === p.total ? "✓" : "…"}</span> {p.displayName}{" "}
            <span className={styles.muted}>
              {p.voted}/{p.total}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function QuotePrompt({
  details,
  onConfirm,
  onNewRound,
  onDismiss,
  busy,
}: {
  details: QuoteChangedDetails;
  onConfirm: () => void;
  onNewRound: () => void;
  onDismiss: () => void;
  busy: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus(), []);
  const was = details.previousCents === null ? "non noto" : euro(details.previousCents);
  const now = details.currentCents === null ? "non noto" : euro(details.currentCents);
  return (
    <div className={styles.quotePrompt} role="alertdialog" aria-labelledby="quote-title" aria-describedby="quote-text" tabIndex={-1} ref={ref}>
      <h3 id="quote-title" className={styles.subTitle}>
        Il prezzo è cambiato
      </h3>
      <p id="quote-text">
        Durante il voto la spesa stimata era {was}, adesso è {now}
        {details.deltaCents ? ` (${details.deltaCents > 0 ? "+" : "−"}${euro(Math.abs(details.deltaCents))})` : ""}.{" "}
        {details.requiresNewRound ? "Così non rispetta più il budget della stanza: serve un nuovo round." : "Confermi la scelta con il nuovo prezzo?"}
      </p>
      <div className="fill-rows">
        {details.requiresNewRound ? (
          <Button onClick={onNewRound}>Nuovo round</Button>
        ) : (
          <Button onClick={onConfirm} disabled={busy}>
            Sì, scegli con il nuovo prezzo
          </Button>
        )}
        <Button variant="secondary" onClick={onDismiss}>
          Non ora
        </Button>
      </div>
    </div>
  );
}

/** Every ballot is in, or the round is over: the ranking counts. */
const votingDone = (round: NonNullable<RoomView["round"]>) => round.status !== "voting" || round.progress.every((p) => p.voted === p.total);

function Results({ room, onNewRound }: { room: RoomView; onNewRound: () => void }) {
  const round = room.round!;
  const isHost = room.me.role === "host";
  const [quote, setQuote] = useState<{ candidateId: string; details: QuoteChangedDetails } | null>(null);
  const choose = useRoomAction(
    room.id,
    (v: { candidateId: string; quoteId: string | null }) =>
      withRoomVersion(room.version, (expectedVersion) =>
        api<RoomView>(`/rooms/${room.id}/choose`, { method: "POST", body: { roundId: round.id, candidateId: v.candidateId, quoteId: v.quoteId, expectedVersion } }),
      ),
    () => setQuote(null),
  );
  useEffect(() => {
    const err = choose.error;
    if (err instanceof ApiError && err.code === "QUOTE_CHANGED" && choose.variables) setQuote({ candidateId: choose.variables.candidateId, details: err.details as QuoteChangedDetails });
  }, [choose.error, choose.variables]);

  const ranked = [...round.candidates].sort((a, b) => a.result.rank - b.result.rank);
  // One filled button: the first dish that can be chosen, which is not always the first of the ranking.
  const best = ranked.find((c) => c.result.selectable);
  // Until the last ballot nothing is selectable, and a partial ranking only nudges the others.
  if (!votingDone(round))
    return isHost && room.state === "voting" ? (
      <div className={styles.hostBar}>
        <p>I risultati arrivano quando hanno votato tutti.</p>
        <Button variant="secondary" className="fill-narrow" onClick={onNewRound}>
          Nuovo round con altre ricette
        </Button>
      </div>
    ) : null;
  return (
    <section className={styles.panel} aria-labelledby="results-title">
      <h2 id="results-title" className={styles.panelTitle}>
        Ecco com'è andata
      </h2>
      <ol className={styles.results}>
        {ranked.map((c) => (
          <li key={c.id} className={styles.result} data-tone={OUTCOME_TONE[c.result.outcome]}>
            <span className={styles.rank} aria-label={`Posizione ${c.result.rank}`}>
              {c.result.rank}
            </span>
            <Thumb card={c} size="s" />
            <span className={styles.resultBody}>
              <span className={styles.pickTitle}>{c.title}</span>
              <span className={styles.outcome} data-tone={OUTCOME_TONE[c.result.outcome]}>
                {OUTCOME_LABELS[c.result.outcome]}
              </span>
              <span className={styles.counts}>
                {c.result.yes} sì · {c.result.maybe} forse · {c.result.no} no
                {c.result.missing ? ` · ${c.result.missing} da votare` : ""}
                {priceLabel(c.estimate) ? ` · ${priceLabel(c.estimate)}` : ""}
              </span>
            </span>
            {isHost && c.result.selectable && room.state === "voting" ? (
              <Button variant={c === best ? "primary" : "secondary"} className="fill-narrow" onClick={() => choose.mutate({ candidateId: c.id, quoteId: c.quoteId })} disabled={choose.isPending}>
                Scegli questa
              </Button>
            ) : null}
          </li>
        ))}
      </ol>
      {quote ? (
        <QuotePrompt
          details={quote.details}
          busy={choose.isPending}
          onConfirm={() => choose.mutate({ candidateId: quote.candidateId, quoteId: quote.details.quoteId })}
          onNewRound={() => {
            setQuote(null);
            onNewRound();
          }}
          onDismiss={() => setQuote(null)}
        />
      ) : null}
      {choose.error && !(choose.error instanceof ApiError && choose.error.code === "QUOTE_CHANGED") ? (
        <p className={f.error} role="alert">
          {(choose.error as Error).message}
        </p>
      ) : null}
      {isHost && room.state === "voting" ? (
        <div className={styles.newRound}>
          <p className={f.hint}>
            {ranked.some((c) => c.result.selectable)
              ? "Puoi scegliere un piatto con un accordo unanime o un compromesso (nessun No)."
              : "Nessun piatto è ancora sceglibile: serve almeno un Sì e nessun No."}
          </p>
          <Button variant="secondary" className="fill-narrow" onClick={onNewRound}>
            Nuovo round con altre ricette
          </Button>
        </div>
      ) : null}
    </section>
  );
}

function Chosen({ room, onNewRound }: { room: RoomView; onNewRound: () => void }) {
  const c = room.chosen!;
  const href = recipeHref(room.id, c);
  return (
    <section className={`${styles.winner} brand-surface`} aria-labelledby="chosen-title">
      <Thumb card={c} size="l" />
      <div className={styles.winnerBody}>
        <p className={styles.kicker}>Si mangia</p>
        <h2 id="chosen-title" className={styles.winnerTitle}>
          {c.title}
        </h2>
        <p className={styles.tileMeta}>{recipeMeta(c)}</p>
        <div className="fill-rows" style={{ "--side-by-side": "17rem" } as CSSProperties}>
          {href ? <ButtonLink to={href}>Apri la ricetta</ButtonLink> : null}
          {room.me.role === "host" && room.state === "chosen" ? (
            <Button variant="secondary" onClick={onNewRound}>
              Rifacciamo
            </Button>
          ) : null}
        </div>
      </div>
    </section>
  );
}

export function VotePanel({ room }: { room: RoomView }) {
  const isHost = room.me.role === "host";
  const [replanning, setReplanning] = useState(false);
  const round = room.round;
  // A new round arrived (ours or from another tab): leave the picker.
  const roundId = round?.id;
  useEffect(() => setReplanning(false), [roundId]);
  const finished = room.state === "closed" || room.state === "expired";

  if (isHost && !finished && (room.state === "lobby" || replanning))
    return <CandidatePicker room={room} onCancel={replanning ? () => setReplanning(false) : undefined} />;

  if (room.state === "chosen" && room.chosen) return <Chosen room={room} onNewRound={() => setReplanning(true)} />;

  if (!round || room.state === "lobby")
    return (
      <section className={styles.waiting} aria-labelledby="wait-title">
        <span className={styles.waitingDots} aria-hidden="true">
          <span />
          <span />
          <span />
        </span>
        <h2 id="wait-title" className={styles.panelTitle}>
          {finished ? "Non si è votato" : "Si sta preparando il voto"}
        </h2>
        {!finished ? (
          <p className={f.hint}>Chi ha creato la stanza sta scegliendo le ricette. Intanto puoi dire cosa non mangi e cosa hai in casa, qui accanto.</p>
        ) : null}
      </section>
    );

  const results = <Results room={room} onNewRound={() => setReplanning(true)} />;
  const done = votingDone(round);
  return (
    <>
      {/* Once everyone has voted, how it went comes first. The ballots stay mounted where they are,
          so who has just voted keeps the focus. */}
      {done ? results : null}
      <section className={styles.panel} aria-labelledby="vote-title">
        <div className={styles.rowBetween}>
          <h2 id="vote-title" className={styles.panelTitle}>
            {round.meIncluded ? "Vota ogni piatto" : "Si vota"}
          </h2>
          <span className={styles.muted}>Round {round.revision}</span>
        </div>
        <p className={f.hint}>
          Per {round.snapshot.people} {round.snapshot.people === 1 ? "persona" : "persone"}
          {round.snapshot.storeName ? ` · prezzi di ${round.snapshot.storeName}` : ""}
          {round.snapshot.budget ? ` · budget ${euro(round.snapshot.budget.amountCents)}` : ""}
          {round.snapshot.maxTotalMinutes ? ` · massimo ${round.snapshot.maxTotalMinutes} minuti` : ""}
        </p>
        <Progress room={room} />
        {round.meIncluded ? (
          <ul className={styles.ballots}>
            {round.candidates.map((c) => (
              <Ballot key={c.id} room={room} candidate={c} />
            ))}
          </ul>
        ) : (
          <p className={styles.notice} role="note">
            Sei entrato a voto iniziato: il tuo voto conterà dal prossimo round. Intanto puoi seguire com'è andata.
          </p>
        )}
      </section>
      {done ? null : results}
    </>
  );
}
