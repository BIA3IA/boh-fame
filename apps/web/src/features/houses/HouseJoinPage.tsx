import type { HouseDetail, HouseInvitePreview } from "@boh/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { House } from "lucide-react";
import { type FormEvent, useEffect, useId, useState } from "react";
import { useNavigate } from "react-router";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { PageHeader, Reading } from "../../components/ui/Page.tsx";
import { ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { meQuery } from "../../lib/queries.ts";
import { SignInPanel } from "../account/AccountGate.tsx";
import { useAccess } from "../account/account.ts";
import { expiryLabel, rememberedName, rememberName, tokenFrom } from "../rooms/data.ts";
import f from "../forms.module.css";
import { houseKeys, memberCountLabel } from "./data.ts";
import styles from "./houses.module.css";

const PENDING = "bohfame.pendingHouseInvite";

/**
 * The token arrives in the fragment (§5.1). It moves to this tab's storage and
 * leaves the address bar at once: not in the history, not in the sign-in
 * return address (which the server keeps), not in a link copied from here.
 * After signing in the page finds it again.
 */
function useHouseInviteToken(): string | null {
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
    <Reading>
      <PageHeader title={title} lead={text} />
      <div className={styles.inline}>
        <ButtonLink to="/casa">Vai alle tue case</ButtonLink>
      </div>
    </Reading>
  );
}

/** A 4xx is an answer about the link; no network (status 0) or a 5xx is not, and is retried. */
const invalidLink = (err: unknown) => err instanceof ApiError && err.code !== "NETWORK" && err.status >= 400 && err.status < 500;

/** The token is dead: forget it, or it would come back on the next visit to /casa/invito. */
function NotValid() {
  useEffect(() => forgetPending(), []);
  return <Unavailable {...NOT_VALID} />;
}

function AlreadyIn({ houseId, houseName }: { houseId: string; houseName: string }) {
  useEffect(() => forgetPending(), []);
  return (
    <Reading>
      <PageHeader title="Sei già in questa casa" lead={`Sei già in «${houseName}»: non serve un altro invito.`} />
      <ButtonLink to={`/casa/${houseId}`}>Apri la casa</ButtonLink>
    </Reading>
  );
}

const NOT_VALID = { title: "Questo invito non vale più", text: "È scaduto, è stato revocato o è già stato usato. Chiedi a chi ti ha invitato un link nuovo." };

export function HouseJoinPage() {
  const token = useHouseInviteToken();
  const access = useAccess();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [displayName, setDisplayName] = useState(rememberedName);
  const nameId = useId();

  const preview = useQuery({
    // The account matters only for «Sei già in questa casa».
    queryKey: ["house-invite-preview", token, access],
    enabled: token !== null && access !== "loading",
    queryFn: () => api<HouseInvitePreview>("/houses/invite-preview", { method: "POST", body: { token } }),
    retry: (count, err) => !invalidLink(err) && count < 2,
    staleTime: 30_000,
  });

  const join = useMutation({
    mutationFn: () => api<HouseDetail>("/houses/join", { method: "POST", body: { token, displayName: displayName.trim() } }),
    onSuccess: (house) => {
      forgetPending();
      rememberName(displayName);
      qc.setQueryData(houseKeys.one(house.id), house);
      void qc.invalidateQueries({ queryKey: houseKeys.all, exact: true });
      void qc.invalidateQueries({ queryKey: meQuery.queryKey });
      void navigate(`/casa/${house.id}`, { replace: true });
    },
  });

  if (!token) return <Unavailable title="Invito non trovato" text="Il link sembra incompleto. Chiedi a chi ti ha invitato di mandartelo di nuovo." />;
  if (access === "loading" || preview.isPending) return <Loading label="Apriamo l'invito…" />;
  if (preview.error) {
    if (invalidLink(preview.error)) return <NotValid />;
    return <ErrorState error={preview.error} onRetry={() => void preview.refetch()} />;
  }
  const p = preview.data;
  if (p.memberOfHouseId) return <AlreadyIn houseId={p.memberOfHouseId} houseName={p.houseName} />;
  const full = p.memberCount >= p.maxMembers;
  const joinError = join.error instanceof ApiError ? join.error : null;
  // Expired, revoked, used up, or made before this person was removed: always the same answer (§5.3).
  if (joinError?.status === 404) return <NotValid />;
  const nameError = joinError?.code === "NAME_TAKEN" ? joinError.message : joinError?.fieldErrors.displayName?.[0];

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (displayName.trim()) join.mutate();
  };

  return (
    <>
      <PageHeader title={`Entra in «${p.houseName}»`} lead={`${p.inviterName} ti invita a condividere la casa.`} />
      <div className={styles.joinGrid}>
        <aside className={styles.invitePreview} aria-label="L'invito">
          <span className={styles.inviteIcon} aria-hidden="true">
            <Icon as={House} size={28} />
          </span>
          <dl className={styles.facts}>
            <div>
              <dt>Chi invita</dt>
              <dd>{p.inviterName}</dd>
            </div>
            <div>
              <dt>In casa ora</dt>
              <dd>
                {memberCountLabel(p.memberCount)} su {p.maxMembers}
              </dd>
            </div>
            <div>
              <dt>Validità</dt>
              <dd>{expiryLabel(p.expiresAt)}</dd>
            </div>
          </dl>
        </aside>
        <div className={styles.panel}>
          <h2 className={styles.panelTitle}>Cosa vuol dire entrare</h2>
          <ul className={styles.shares}>
            <li>Condividerai dispensa, liste della spesa e calendario di casa: tutti li vedono e li cambiano, anche il passato.</li>
            <li>Gli altri non vedono le tue esigenze alimentari, ma chi vive con te può dedurle dalle ricette escluse.</li>
            <li>Quello che scrivi in casa resta alla casa anche se esci.</li>
            <li>Storico, preferiti, ricette private, dispense, liste e calendario tuoi restano solo tuoi.</li>
          </ul>
          {full ? (
            <p className={f.error} role="alert">
              La casa è piena: ci sono già {p.maxMembers} persone. Chiedi a {p.inviterName} di fare posto.
            </p>
          ) : access !== "account" ? (
            <SignInPanel title="Per entrare serve un account" compact>
              Chiedilo a chi ti ha invitato. Se ce l'hai già, accedi: dopo ritrovi qui questo invito.
            </SignInPanel>
          ) : (
            <form className={styles.stack} onSubmit={submit} noValidate>
              <div className={f.field}>
                <label className={f.label} htmlFor={nameId}>
                  Il tuo nome in casa
                </label>
                <input
                  id={nameId}
                  className={f.input}
                  value={displayName}
                  maxLength={40}
                  autoComplete="nickname"
                  onChange={(e) => setDisplayName(e.target.value)}
                  aria-invalid={nameError ? true : undefined}
                  aria-describedby={`${nameId}-hint`}
                />
                <p id={`${nameId}-hint`} className={nameError ? f.error : f.hint}>
                  {nameError ?? "Lo vedono solo le persone della casa."}
                </p>
              </div>
              {joinError && !nameError ? <ErrorState error={joinError} /> : null}
              <div>
                <Button type="submit" size="large" disabled={!displayName.trim() || join.isPending}>
                  {join.isPending ? "Entriamo…" : "Entra nella casa"}
                </Button>
              </div>
            </form>
          )}
        </div>
      </div>
    </>
  );
}
