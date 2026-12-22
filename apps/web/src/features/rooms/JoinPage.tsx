import type { InvitePreview, RoomView } from "@boh/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useId, useState } from "react";
import { Navigate, useNavigate } from "react-router";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { Disclosure } from "../../components/ui/Disclosure.tsx";
import { PageHeader } from "../../components/ui/Page.tsx";
import { ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { dietaryQuery, ensureGuestSession, queryKeys } from "../../lib/queries.ts";
import { useAccess } from "../account/account.ts";
import f from "../forms.module.css";
import { ConstraintsEditor, type ConstraintsDraft, draftFromProfile, EMPTY_DRAFT, toConstraints } from "./ConstraintsEditor.tsx";
import { expiryLabel, MODE_LABELS, putRoom, rememberedName, rememberName, tokenFrom } from "./data.ts";
import { ModeIcon } from "./ModeIcon.tsx";
import styles from "./rooms.module.css";
import { TasteSwitch } from "./TasteSwitch.tsx";

const PENDING = "bohfame.pendingInvite";

/**
 * The token arrives in the URL fragment. It is moved to this tab's storage and
 * removed from the address bar at once, so it does not end up in the history,
 * in screenshots or in a link copied from here.
 */
function useInviteToken(): string | null {
  const [token] = useState<string | null>(() => {
    const fromHash = tokenFrom(window.location.hash);
    try {
      if (fromHash) window.sessionStorage.setItem(PENDING, fromHash);
      return fromHash ?? window.sessionStorage.getItem(PENDING);
    } catch {
      return fromHash;
    }
  });
  useEffect(() => {
    if (window.location.hash) window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
  }, []);
  return token;
}

function forgetPending() {
  try {
    window.sessionStorage.removeItem(PENDING);
  } catch {
    /* nothing to forget */
  }
}

function Unavailable({ title, text }: { title: string; text: string }) {
  return (
    <>
      <PageHeader title={title} lead={text} />
      <div className={styles.inline}>
        <ButtonLink to="/gruppi">Vai a Decidiamo insieme</ButtonLink>
      </div>
    </>
  );
}

export function JoinPage() {
  const token = useInviteToken();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [displayName, setDisplayName] = useState(rememberedName);
  // Signed in: start from one's own allergies and avoided foods (spec §14.2), still editable
  // here. `null` means untouched, so the profile can arrive after the page.
  const [edited, setConstraints] = useState<ConstraintsDraft | null>(null);
  const access = useAccess();
  const profile = useQuery({ ...dietaryQuery, enabled: access === "account" });
  const own = profile.data && (profile.data.allergens.length > 0 || profile.data.avoidedIngredients.length > 0) ? profile.data : null;
  const constraints = edited ?? (own ? draftFromProfile(own) : EMPTY_DRAFT);
  // Until the profile is known, nothing to edit or submit: a draft started now would drop it.
  const waitingProfile = access === "loading" || (access === "account" && profile.isPending);
  const [nameError, setNameError] = useState<string | null>(null);
  const nameId = useId();
  // «Usa i miei gusti per i suggerimenti»: off unless chosen, and only with an account (§6).
  const [useTaste, setUseTaste] = useState(false);

  const preview = useQuery({
    queryKey: ["invite-preview", token],
    enabled: token !== null,
    queryFn: () => api<InvitePreview>("/rooms/invite-preview", { method: "POST", body: { token } }),
    retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 2,
    staleTime: 30_000,
  });

  const join = useMutation({
    mutationFn: async () => {
      await ensureGuestSession();
      return api<RoomView>("/rooms/join", { method: "POST", body: { token, displayName: displayName.trim(), constraints: toConstraints(constraints), useTaste: access === "account" && useTaste } });
    },
    onSuccess: (room) => {
      forgetPending();
      rememberName(displayName);
      putRoom(qc, room);
      void qc.invalidateQueries({ queryKey: queryKeys.me });
      void navigate(`/gruppi/${room.id}`, { replace: true });
    },
  });

  if (!token) return <Unavailable title="Invito non trovato" text="Il link sembra incompleto. Chiedi a chi ti ha invitato di mandartelo di nuovo, oppure incolla il codice nella pagina dei gruppi." />;
  if (preview.isPending) return <Loading label="Apriamo l'invito…" />;
  if (preview.error) {
    if (preview.error instanceof ApiError && (preview.error.status === 404 || preview.error.status === 422 || preview.error.status === 400))
      return <Unavailable title="Invito non valido" text="Questo invito è scaduto o è stato sostituito da uno nuovo. Chiedi a chi ti ha invitato il link aggiornato." />;
    return <ErrorState error={preview.error} onRetry={() => void preview.refetch()} />;
  }
  const p = preview.data;
  if (p.memberOfRoomId) {
    forgetPending();
    return <Navigate to={`/gruppi/${p.memberOfRoomId}`} replace />;
  }
  const roomName = p.roomName ?? (p.mode === "wheel" ? "una ruota della fortuna" : "una stanza");
  if (p.state === "closed" || p.state === "expired")
    return <Unavailable title={p.state === "closed" ? "Stanza chiusa" : "Stanza scaduta"} text={`${p.hostName} ha già chiuso ${roomName}, o il tempo è finito. Se volete decidere ancora, apritene una nuova.`} />;
  const full = p.memberCount >= p.maxMembers;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!displayName.trim()) {
      setNameError("Scrivi come ti chiameranno gli altri.");
      return;
    }
    setNameError(null);
    join.mutate();
  };

  return (
    <>
      <PageHeader title={p.roomName ? `Entra in «${p.roomName}»` : "Entra nella stanza"} lead={`${p.hostName} ti ha invitato a decidere insieme cosa cucinare.`} />
      <div className={styles.joinGrid}>
        <aside className={styles.invitePreview} aria-label="L'invito" data-mode={p.mode}>
          <span className={styles.inviteIcon} aria-hidden="true">
            <ModeIcon mode={p.mode} />
          </span>
          <dl className={styles.facts}>
            <div>
              <dt>Come si sceglie</dt>
              <dd>{MODE_LABELS[p.mode]}</dd>
            </div>
            <div>
              <dt>Dentro ora</dt>
              <dd>
                {p.memberCount} su {p.maxMembers}
              </dd>
            </div>
            <div>
              <dt>Validità</dt>
              <dd>{expiryLabel(p.expiresAt)}</dd>
            </div>
          </dl>
        </aside>
        {full ? (
          <div className={styles.panel} role="alert">
            <h2 className={styles.panelTitle}>La stanza è piena</h2>
            <p className={f.hint}>Ci sono già {p.maxMembers} persone. Chiedi a chi l'ha creata di fare posto.</p>
          </div>
        ) : (
          <form className={`${styles.panel} ${styles.stack}`} onSubmit={submit} noValidate>
            <div className={`${f.field} ${styles.field}`}>
              <label className={f.label} htmlFor={nameId}>
                Il tuo nome
              </label>
              <input
                id={nameId}
                className={f.input}
                value={displayName}
                maxLength={40}
                autoComplete="nickname"
                onChange={(e) => setDisplayName(e.target.value)}
                aria-invalid={nameError ? true : undefined}
                aria-describedby={nameError ? `${nameId}-error` : `${nameId}-hint`}
              />
              {nameError ? (
                <p id={`${nameId}-error`} className={f.error}>
                  {nameError}
                </p>
              ) : (
                <p id={`${nameId}-hint`} className={f.hint}>
                  Lo vedono gli altri della stanza. Niente account, niente email.
                </p>
              )}
            </div>
            <Disclosure title="Diete o ingredienti da evitare? (facoltativo)">
              {waitingProfile ? (
                <p className={f.hint}>Un attimo, prendiamo le tue impostazioni…</p>
              ) : (
                <ConstraintsEditor legend="I tuoi vincoli in questa stanza" value={constraints} onChange={setConstraints} fromProfile={own !== null} />
              )}
            </Disclosure>
            {access === "account" ? <TasteSwitch checked={useTaste} onChange={setUseTaste} /> : null}
            {join.error ? <ErrorState error={join.error} /> : null}
            <div>
              <Button type="submit" size="large" disabled={join.isPending || waitingProfile}>
                {join.isPending ? "Entriamo…" : "Entra nella stanza"}
              </Button>
            </div>
            <p className={f.hint}>La tua dispensa e le tue ricette restano private: le condividi tu, una per una, solo se vuoi.</p>
          </form>
        )}
      </div>
    </>
  );
}
