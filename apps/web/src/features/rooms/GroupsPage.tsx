import { ALLERGEN_LABELS, type RoomCreated, type RoomMode } from "@boh/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useId, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { Button } from "../../components/ui/Button.tsx";
import { PageHeader } from "../../components/ui/Page.tsx";
import { ErrorState } from "../../components/ui/Status.tsx";
import { api, ApiError, newIdempotencyKey } from "../../lib/api.ts";
import { dietaryQuery, ensureGuestSession, queryKeys } from "../../lib/queries.ts";
import { useAccess } from "../account/account.ts";
import { draftFromProfile, toConstraints } from "./ConstraintsEditor.tsx";
import f from "../forms.module.css";
import { expiryLabel, MODE_LABELS, people, putRoom, rememberedName, rememberName, roomsQuery, roomTitle, saveInvite, stateLabel, tokenFrom } from "./data.ts";
import { ModeIcon } from "./ModeIcon.tsx";
import styles from "./rooms.module.css";

const MODES: Array<{ mode: RoomMode; title: string; text: string }> = [
  { mode: "vote", title: "Votiamo", text: "Scegli da 3 a 12 ricette, ognuno vota Sì, Forse o No. Vince quello su cui siete d'accordo." },
  { mode: "wheel", title: "Ruota della fortuna", text: "Ognuno mette un piatto sulla ruota, poi si gira. Decide il caso, uguale per tutti." },
];

function CreateRoom() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  // The mode lives in the address (?modo=ruota), so the home's shortcuts and the radio buttons
  // always agree, and the menu's «Decidiamo insieme» brings back the vote.
  const [params, setParams] = useSearchParams();
  const mode: RoomMode = params.get("modo") === "ruota" ? "wheel" : "vote";
  const setMode = (next: RoomMode) =>
    setParams(
      (p) => {
        if (next === "wheel") p.set("modo", "ruota");
        else p.delete("modo");
        return p;
      },
      { replace: true, preventScrollReset: true },
    );
  const [name, setName] = useState("");
  const [displayName, setDisplayName] = useState(rememberedName);
  const [nameError, setNameError] = useState<string | null>(null);
  const key = useRef(newIdempotencyKey());
  const ids = { name: useId(), me: useId(), meError: useId() };
  // Signed in: one's own allergies and avoided foods are the starting copy for the room (spec §14.2).
  const access = useAccess();
  const profile = useQuery({ ...dietaryQuery, enabled: access === "account" });
  const own = profile.data && (profile.data.allergens.length > 0 || profile.data.avoidedIngredients.length > 0) ? profile.data : null;
  // Never create the room before the profile is known: it would start without the allergies.
  const waitingProfile = access === "loading" || (access === "account" && profile.isPending);

  const create = useMutation({
    mutationFn: async () => {
      await ensureGuestSession();
      return api<RoomCreated>("/rooms", {
        method: "POST",
        idempotencyKey: key.current,
        body: { name: name.trim() || null, displayName: displayName.trim(), mode, ...(own ? { constraints: toConstraints(draftFromProfile(own)) } : {}) },
      });
    },
    onSuccess: (out) => {
      key.current = newIdempotencyKey();
      saveInvite(out.room.id, out.inviteToken);
      rememberName(displayName);
      putRoom(qc, out.room);
      void qc.invalidateQueries({ queryKey: queryKeys.me });
      void navigate(`/gruppi/${out.room.id}`);
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!displayName.trim()) {
      setNameError("Scrivi come ti chiameranno gli altri.");
      return;
    }
    setNameError(null);
    create.mutate();
  };

  return (
    <section className={`${styles.panel} ${styles.create}`} aria-labelledby="create-title">
      <h2 id="create-title" className={styles.panelTitle}>
        Apri una stanza
      </h2>
      <form onSubmit={submit} noValidate className={styles.stack}>
        <fieldset className={styles.modeFieldset}>
          <legend className={f.label}>Come scegliete?</legend>
          <div className={styles.modeGrid}>
            {MODES.map((m) => (
              <label key={m.mode} className={styles.modeCard} data-mode={m.mode}>
                <input type="radio" name="mode" value={m.mode} checked={mode === m.mode} onChange={() => setMode(m.mode)} className={styles.modeRadio} />
                <span className={styles.modeIcon} aria-hidden="true">
                  <ModeIcon mode={m.mode} />
                </span>
                <span className={styles.modeTitle}>{m.title}</span>
                <span className={styles.modeText}>{m.text}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <div className={styles.formRow}>
          <div className={f.field}>
            <label className={f.label} htmlFor={ids.me}>
              Il tuo nome
            </label>
            <input
              id={ids.me}
              className={f.input}
              value={displayName}
              maxLength={40}
              autoComplete="nickname"
              onChange={(e) => setDisplayName(e.target.value)}
              aria-invalid={nameError ? true : undefined}
              aria-describedby={nameError ? ids.meError : undefined}
            />
            {nameError ? (
              <p id={ids.meError} className={f.error}>
                {nameError}
              </p>
            ) : null}
          </div>
          <div className={f.field}>
            <label className={f.label} htmlFor={ids.name}>
              Nome della stanza <span className={styles.optional}>(facoltativo)</span>
            </label>
            <input id={ids.name} className={f.input} value={name} maxLength={80} placeholder="Cena di venerdì" onChange={(e) => setName(e.target.value)} />
          </div>
        </div>
        {create.error ? <ErrorState error={create.error} /> : null}
        {/* The hint on the left, the button on the right, where the form ends (the owner's choice); on a phone the button fills the row, like the ones below. */}
        <div className={styles.createFoot}>
          <p className={f.hint}>Riceverai un link da mandare agli altri. Nessuno deve registrarsi: basta un nome.</p>
          <Button type="submit" size="large" className="fill-narrow" disabled={create.isPending || waitingProfile}>
            {create.isPending ? "Un attimo…" : mode === "wheel" ? "Crea la ruota" : "Crea la stanza"}
          </Button>
        </div>
        {own ? (
          <p className={f.hint}>
            Dalle tue impostazioni porti nella stanza: {[...own.allergens.map((a) => ALLERGEN_LABELS[a]), ...own.avoidedIngredients.map((i) => i.name)].join(", ")}. Nella
            stanza puoi cambiarli solo per lei.
          </p>
        ) : null}
      </form>
    </section>
  );
}

function JoinByCode() {
  const navigate = useNavigate();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const token = tokenFrom(text);
    if (!token) {
      setError("Questo non sembra un invito: incolla il link intero o il codice che ti hanno mandato.");
      return;
    }
    void navigate(`/invito#${token}`);
  };
  return (
    <section className={styles.panel} aria-labelledby="join-title">
      <h2 id="join-title" className={styles.panelTitle}>
        Ti hanno invitato?
      </h2>
      <form onSubmit={submit} noValidate className={styles.inline}>
        <div className={`${f.field} ${styles.field}`}>
          <label className={f.label} htmlFor={id}>
            Link o codice dell'invito
          </label>
          <input
            id={id}
            className={f.input}
            value={text}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => {
              setText(e.target.value);
              // The error was about the old text: typing makes it stale.
              setError(null);
            }}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${id}-error` : undefined}
          />
        </div>
        <Button type="submit" variant="secondary" className="fill-narrow">
          Apri l'invito
        </Button>
      </form>
      {error ? (
        <p id={`${id}-error`} className={f.error} role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}

/** The rooms still open, to get back in. Closed and expired ones aren't listed: no history here. */
function OpenRooms() {
  const rooms = useQuery(roomsQuery);
  if (rooms.error && !(rooms.error instanceof ApiError && rooms.error.status === 401)) return <ErrorState error={rooms.error} onRetry={() => void rooms.refetch()} />;
  // A room can expire while the page is open: the clock decides too, not only the last fetch.
  const now = Date.now();
  const open = (rooms.data ?? []).filter((r) => r.state !== "closed" && r.state !== "expired" && Date.parse(r.expiresAt) > now);
  if (open.length === 0) return null;
  return (
    <section aria-labelledby="mine-title" className={styles.panel}>
      <h2 id="mine-title" className={styles.panelTitle}>
        {open.length === 1 ? "La tua stanza aperta" : "Le tue stanze aperte"}
      </h2>
      <ul className={styles.roomList}>
        {open.map((r) => (
          <li key={r.id} className={styles.roomItem}>
            <span className={styles.roomIcon} aria-hidden="true" data-mode={r.mode}>
              <ModeIcon mode={r.mode} size={22} still />
            </span>
            <span className={styles.roomItemBody}>
              <Link to={`/gruppi/${r.id}`} className={styles.roomLink}>
                {roomTitle(r)}
              </Link>
              <span className={styles.roomMeta}>
                {MODE_LABELS[r.mode]} · {people(r.memberCount)}
                {r.role === "host" ? " · la gestisci tu" : ""}
                {` · ${expiryLabel(r.expiresAt)}`}
              </span>
            </span>
            <span className={styles.stateBadge} data-state={r.state}>
              {stateLabel(r.state, r.mode)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function GroupsPage() {
  return (
    <>
      <PageHeader title="Boh, decidiamo insieme" lead="Una stanza, un link da mandare nel gruppo e in pochi minuti sapete cosa cucinare. Nessuno deve registrarsi." />
      <div className={styles.groupsGrid}>
        {/* First what is already going on: who comes back is looking for that room. */}
        <OpenRooms />
        <CreateRoom />
        <JoinByCode />
      </div>
    </>
  );
}
