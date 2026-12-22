import type { InviteRotated, RoomMember, RoomView } from "@boh/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RotateCw, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { ConnectionBanner } from "../../components/ui/Controls.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { PageHeader } from "../../components/ui/Page.tsx";
import { ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError } from "../../lib/api.ts";
import f from "../forms.module.css";
import { expiryLabel, inviteLink, MODE_LABELS, people, readInvite, roomKeys, roomQuery, roomTitle, saveInvite, stateLabel } from "./data.ts";
import { useAnnouncer, useConfirm, useRoomAction } from "./hooks.ts";
import { MyPanel } from "./MyPanel.tsx";
import { SettingsPanel } from "./SettingsPanel.tsx";
import { VotePanel } from "./VotePanel.tsx";
import { WheelPanel } from "./WheelPanel.tsx";
import styles from "./rooms.module.css";

const initial = (name: string) => name.trim().charAt(0).toUpperCase() || "?";

function Members({ room }: { room: RoomView }) {
  const isHost = room.me.role === "host";
  const open = room.state !== "closed" && room.state !== "expired";
  const [asking, setAsking] = useState<string | null>(null);
  const remove = useRoomAction(room.id, (m: RoomMember) => api<RoomView>(`/rooms/${room.id}/members/${m.id}`, { method: "DELETE" }), () => setAsking(null));
  return (
    <section aria-labelledby="members-title" className={styles.members}>
      <h2 id="members-title" className="visually-hidden">
        Chi c'è
      </h2>
      <ul className={styles.memberList}>
        {room.members.map((m) => (
          <li key={m.id} className={styles.member} data-me={m.isMe ? "true" : undefined} data-waiting={m.waiting ? "true" : undefined}>
            <span className={styles.avatar} aria-hidden="true" data-role={m.role}>
              {initial(m.displayName)}
            </span>
            <span className={styles.memberText}>
              <span className={styles.memberName}>
                {m.displayName}
                {m.isMe ? " (tu)" : ""}
              </span>
              <span className={styles.memberRole}>{m.role === "host" ? "ha creato la stanza" : m.waiting ? "entra al prossimo round" : "partecipa"}</span>
            </span>
            {isHost && !m.isMe && open ? (
              asking === m.id ? (
                <span className={styles.confirmInline}>
                  <Button variant="danger" onClick={() => remove.mutate(m)} disabled={remove.isPending}>
                    Togli {m.displayName}
                  </Button>
                  <Button variant="secondary" onClick={() => setAsking(null)}>
                    Annulla
                  </Button>
                </span>
              ) : (
                <button type="button" className={styles.iconButton} aria-label={`Togli ${m.displayName} dalla stanza`} onClick={() => setAsking(m.id)}>
                  <Icon as={X} />
                </button>
              )
            ) : null}
          </li>
        ))}
      </ul>
      {remove.error ? (
        <p className={f.error} role="alert">
          {(remove.error as Error).message}
        </p>
      ) : null}
      <p className={styles.membersMeta}>
        {people(room.members.length)} su {room.maxMembers} · a tavola in {room.settings.people}
      </p>
    </section>
  );
}

/**
 * The host's invite. The server stores only the token's hash, so the link
 * lives in this browser; from another device the host makes a new one, which
 * replaces the old one (spec §14.3).
 */
function InvitePanel({ room }: { room: RoomView }) {
  const qc = useQueryClient();
  const [token, setToken] = useState(() => readInvite(room.id));
  const [status, setStatus] = useState("");
  const [revoking, askRevoke, cancelRevoke] = useConfirm();
  const rotate = useMutation({
    mutationFn: () => api<InviteRotated>(`/rooms/${room.id}/invites/rotate`, { method: "POST" }),
    onSuccess: (out) => {
      saveInvite(room.id, out.inviteToken);
      setToken(out.inviteToken);
      setStatus("Nuovo link pronto: quello vecchio non funziona più.");
      void qc.invalidateQueries({ queryKey: roomKeys.one(room.id) });
    },
  });
  const revoke = useRoomAction(room.id, () => api<RoomView>(`/rooms/${room.id}/invites`, { method: "DELETE" }), () => {
    saveInvite(room.id, null);
    setToken(null);
    cancelRevoke();
    setStatus("Invito disattivato: nessuno può più entrare con il vecchio link.");
  });
  const link = token && room.inviteActive ? inviteLink(token) : null;
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";

  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setStatus("Link copiato: incollalo nel gruppo.");
    } catch {
      setStatus("Non riusciamo a copiare da qui: seleziona il link e copialo a mano.");
    }
  };
  const share = async () => {
    if (!link) return;
    try {
      await navigator.share({ title: roomTitle(room), text: "Decidiamo insieme cosa cucinare:", url: link });
    } catch {
      /* closed by the user */
    }
  };

  return (
    <section className={styles.invite} aria-labelledby="invite-title">
      <h2 id="invite-title" className={styles.panelTitle}>
        Invita gli altri
      </h2>
      {link ? (
        <>
          <label className="visually-hidden" htmlFor="invite-link">
            Link d'invito
          </label>
          <div className={styles.inviteRow}>
            <input id="invite-link" className={`${f.input} ${styles.inviteInput}`} readOnly value={link} onFocus={(e) => e.currentTarget.select()} />
            <Button onClick={() => void copy()}>Copia il link</Button>
            {canShare ? (
              <Button variant="secondary" onClick={() => void share()}>
                Condividi…
              </Button>
            ) : null}
          </div>
          <p className={f.hint}>Chi ha il link entra con un nome, senza account. Vale finché la stanza è aperta.</p>
          <div className={revoking ? styles.inline : `${styles.inline} ${styles.sameWidth}`}>
            {revoking ? (
              <>
                <Button variant="danger" onClick={() => revoke.mutate(undefined)} disabled={revoke.isPending}>
                  Sì, disattiva il link
                </Button>
                <Button variant="secondary" onClick={cancelRevoke}>
                  Annulla
                </Button>
              </>
            ) : (
              <>
                <Button variant="quiet" onClick={() => rotate.mutate()} disabled={rotate.isPending}>
                  Crea un link nuovo
                </Button>
                <Button variant="quiet" onClick={askRevoke}>
                  Disattiva l'invito
                </Button>
              </>
            )}
          </div>
        </>
      ) : (
        <>
          <p className={f.hint}>
            {room.inviteActive
              ? "Il link è stato creato su un altro dispositivo e qui non lo abbiamo. Creane uno nuovo: il vecchio smetterà di funzionare."
              : "L'invito non è attivo: nessuno può entrare finché non ne crei uno."}
          </p>
          <div>
            <Button onClick={() => rotate.mutate()} disabled={rotate.isPending}>
              {rotate.isPending ? "Un attimo…" : "Crea il link d'invito"}
            </Button>
          </div>
        </>
      )}
      {rotate.error ? (
        <p className={f.error} role="alert">
          {(rotate.error as Error).message}
        </p>
      ) : null}
      <p role="status" className={styles.statusLine}>
        {status}
      </p>
    </section>
  );
}

function ListCard({ room }: { room: RoomView }) {
  if (!room.list) return null;
  const { itemCount, checkedCount, recipeTitles } = room.list;
  const pct = itemCount ? Math.round((checkedCount / itemCount) * 100) : 0;
  return (
    <section className={styles.listCard} aria-labelledby="room-list-title">
      <div>
        <h2 id="room-list-title" className={styles.panelTitle}>
          La spesa di tutti
        </h2>
        <p className={f.hint}>
          {recipeTitles.join(", ") || "Righe aggiunte a mano"} · {checkedCount} di {itemCount} prese
        </p>
        <span className={styles.progress} aria-hidden="true">
          <span style={{ transform: `scaleX(${pct / 100})` }} />
        </span>
      </div>
      <ButtonLink to={`/gruppi/${room.id}/lista`} variant="secondary">
        Apri la lista
      </ButtonLink>
    </section>
  );
}

function Leave({ room }: { room: RoomView }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const isHost = room.me.role === "host";
  const [asking, ask, cancel] = useConfirm();
  const leave = useMutation({
    mutationFn: async (): Promise<RoomView | null> =>
      isHost ? api<RoomView>(`/rooms/${room.id}/close`, { method: "POST" }) : (await api<void>(`/rooms/${room.id}/members/${room.me.memberId}`, { method: "DELETE" }), null),
    onSuccess: (out) => {
      cancel();
      if (out) qc.setQueryData(roomKeys.one(room.id), out);
      else {
        qc.removeQueries({ queryKey: roomKeys.one(room.id) });
        void navigate("/gruppi");
      }
      void qc.invalidateQueries({ queryKey: roomKeys.all, exact: true });
    },
  });
  if (room.state === "closed" || room.state === "expired") return null;
  return (
    <section aria-label={isHost ? "Chiudi la stanza" : "Esci dalla stanza"}>
      {asking ? (
        <div className={styles.confirmBox} role="group" aria-label="Conferma">
          <p>
            {isHost
              ? "Chiudendo la stanza nessuno potrà più votare, girare la ruota o cambiare la lista. Resta leggibile fino alla scadenza."
              : "Uscendo, i tuoi voti in corso non contano più e quello che hai condiviso viene tolto dalla stanza."}
          </p>
          <div className={styles.inline}>
            <Button variant="danger" onClick={() => leave.mutate()} disabled={leave.isPending}>
              {isHost ? "Sì, chiudi la stanza" : "Sì, esci"}
            </Button>
            <Button variant="secondary" onClick={cancel}>
              Annulla
            </Button>
          </div>
        </div>
      ) : (
        <Button variant="secondary" onClick={ask} className={styles.phoneWide}>
          {isHost ? "Chiudi la stanza" : "Esci dalla stanza"}
        </Button>
      )}
      {leave.error ? (
        <p className={f.error} role="alert">
          {(leave.error as Error).message}
        </p>
      ) : null}
    </section>
  );
}

/** What changed since the last poll, said once to screen readers. */
function useRoomAnnouncements(room: RoomView | undefined, say: (t: string) => void) {
  const prev = useRef<RoomView | undefined>(undefined);
  useEffect(() => {
    const before = prev.current;
    prev.current = room;
    if (!room || !before || before.id !== room.id) return;
    const joined = room.members.filter((m) => !before.members.some((b) => b.id === m.id));
    const left = before.members.filter((b) => !room.members.some((m) => m.id === b.id));
    const parts: string[] = [];
    if (joined.length) parts.push(`${joined.map((m) => m.displayName).join(", ")} ${joined.length === 1 ? "è entrato" : "sono entrati"}.`);
    if (left.length) parts.push(`${left.map((m) => m.displayName).join(", ")} ${left.length === 1 ? "è uscito" : "sono usciti"}.`);
    if (before.round?.id !== room.round?.id && room.state === "voting") parts.push("Si vota: è iniziato un nuovo round.");
    if (before.state !== "chosen" && room.state === "chosen" && room.chosen) parts.push(`Scelta fatta: ${room.chosen.title}.`);
    if (before.state !== room.state && (room.state === "closed" || room.state === "expired")) parts.push(room.state === "closed" ? "La stanza è stata chiusa." : "La stanza è scaduta.");
    if (room.notice && room.notice !== before.notice) parts.push(room.notice);
    if (parts.length) say(parts.join(" "));
  }, [room, say]);
}

export function RoomPage() {
  const { roomId = "" } = useParams();
  const room = useQuery(roomQuery(roomId));
  const [announcement, say] = useAnnouncer();
  useRoomAnnouncements(room.data, say);

  if (room.isPending) return <Loading label="Entriamo nella stanza…" />;
  if (room.error && !room.data) {
    if (room.error instanceof ApiError && (room.error.status === 404 || room.error.status === 401))
      return (
        <>
          <PageHeader title="Stanza non trovata" lead="Non sei in questa stanza, ne sei uscito, o il link è stato aperto su un altro browser. Chiedi un nuovo invito a chi l'ha creata." />
          <ButtonLink to="/gruppi">Vai a Decidiamo insieme</ButtonLink>
        </>
      );
    return <ErrorState error={room.error} onRetry={() => void room.refetch()} />;
  }
  const r = room.data!;
  const isHost = r.me.role === "host";
  const finished = r.state === "closed" || r.state === "expired";
  const inviteFirst = isHost && !finished && r.members.length === 1;

  return (
    <div className={styles.room} data-mode={r.mode}>
      <PageHeader title={roomTitle(r)}>
        <p className={styles.roomMetaLine}>
          <span className={styles.stateBadge} data-state={r.state}>
            {stateLabel(r.state, r.mode, r.wheel.draws.length > 0)}
          </span>
          {r.name ? <span>{MODE_LABELS[r.mode]}</span> : null}
          {!finished ? <span>{expiryLabel(r.expiresAt)}</span> : null}
          {isHost ? <span>la gestisci tu</span> : null}
        </p>
      </PageHeader>
      <p className="visually-hidden" role="status" aria-live="polite">
        {announcement}
      </p>
      <ConnectionBanner />
      {room.error && room.data ? (
        <p className={styles.syncWarning} role="status">
          Non riusciamo ad aggiornare la stanza: quello che vedi potrebbe non essere l'ultimo stato. Riproviamo da soli.
        </p>
      ) : null}
      {finished ? (
        <div className={styles.finishedBanner} role="note">
          <p>{r.state === "closed" ? "La stanza è chiusa" : "La stanza è scaduta"}: puoi rileggere com'è andata, ma non si può più cambiare niente.</p>
          <ButtonLink to="/gruppi" variant="secondary">
            Aprine una nuova
          </ButtonLink>
        </div>
      ) : null}

      <div className={styles.roomGrid}>
        <div className={styles.roomMain}>
          {r.notice && !finished && r.state === "lobby" ? (
            <p className={styles.notice} role="note">
              <Icon as={RotateCw} size={16} className={styles.noticeIcon} /> {r.notice}
            </p>
          ) : null}
          {/* Alone in the room, inviting is the first thing to do (on phones the side column comes last). */}
          {inviteFirst ? <InvitePanel room={r} /> : null}
          {r.mode === "vote" ? <VotePanel room={r} /> : <WheelPanel room={r} />}
          <ListCard room={r} />
        </div>
        <aside className={styles.roomSide} aria-label="La stanza">
          <Members room={r} />
          {isHost && !finished && !inviteFirst ? <InvitePanel room={r} /> : null}
          {isHost && !finished ? <SettingsPanel room={r} /> : null}
          {!finished ? <MyPanel room={r} /> : null}
          <Leave room={r} />
        </aside>
      </div>
    </div>
  );
}
