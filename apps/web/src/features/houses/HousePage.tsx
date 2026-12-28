import type { HouseDetail, HouseInvite, HouseInviteCreated, HouseMember, PantryDetail, ShoppingList } from "@boh/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarDays, ListChecks, Refrigerator, ShieldCheck, ShieldOff, UserMinus } from "lucide-react";
import { type FormEvent, useId, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { Stepper } from "../../components/ui/Controls.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { ActionMenu } from "../../components/ui/Menu.tsx";
import { PageHeader } from "../../components/ui/Page.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError, newIdempotencyKey } from "../../lib/api.ts";
import { meQuery, queryKeys } from "../../lib/queries.ts";
import { writePreference } from "../../lib/preferences.ts";
import { AccountOnly, GATES } from "../account/AccountGate.tsx";
import { NotFoundPage } from "../misc/NotFoundPage.tsx";
import { housePantryHref } from "../pantry/open.ts";
import { expiryLabel } from "../rooms/data.ts";
import f from "../forms.module.css";
import { houseInviteLink, houseInvitesQuery, houseKeys, houseListsQuery, housePantriesQuery, houseQuery, memberCountLabel } from "./data.ts";
import styles from "./houses.module.css";

const joinedFmt = new Intl.DateTimeFormat("it-IT", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Rome" });

/** Every answer about the house is the fresh house: show it at once. */
function usePutHouse() {
  const qc = useQueryClient();
  return (house: HouseDetail) => {
    qc.setQueryData(houseKeys.one(house.id), house);
    void qc.invalidateQueries({ queryKey: houseKeys.all, exact: true });
  };
}

function MemberRow({ house, member, canManage }: { house: HouseDetail; member: HouseMember; canManage: boolean }) {
  const put = usePutHouse();
  const qc = useQueryClient();
  const patch = useMutation({
    mutationFn: (role: "admin" | "member") => api<HouseDetail>(`/houses/${house.id}/members/${member.id}`, { method: "PATCH", body: { role } }),
    onSuccess: put,
    onError: () => void qc.invalidateQueries({ queryKey: houseKeys.one(house.id) }),
  });
  const remove = useMutation({
    mutationFn: () => api<HouseDetail>(`/houses/${house.id}/members/${member.id}`, { method: "DELETE" }),
    onSuccess: put,
  });
  const error = patch.error ?? remove.error;
  return (
    <li className={styles.member}>
      <span className={styles.memberName}>{member.isMe ? `${member.displayName} (tu)` : member.displayName}</span>
      <p className={styles.meta}>
        {member.role === "admin" ? "Amministra la casa. " : member.manages ? "Gestisce la casa. " : ""}In casa dal {joinedFmt.format(new Date(member.joinedAt))}
        {member.invitedByName ? `, con il link di ${member.invitedByName}` : ""}
      </p>
      {canManage && !member.isMe ? (
        <ActionMenu
          label={`Altro, ${member.displayName}`}
          className={styles.memberMenu!}
          items={[
            member.role === "admin"
              ? { id: "role", label: "Togli il ruolo", icon: ShieldOff, disabled: patch.isPending, onAction: () => patch.mutate("member") }
              : { id: "role", label: "Nomina amministratore", icon: ShieldCheck, disabled: patch.isPending, onAction: () => patch.mutate("admin") },
            {
              id: "remove",
              label: "Togli dalla casa",
              icon: UserMinus,
              disabled: remove.isPending,
              onAction: () => {
                if (window.confirm(`Togliere ${member.displayName} dalla casa? Perde subito l'accesso a dispense, liste e calendario della casa.`)) remove.mutate();
              },
            },
          ]}
        />
      ) : null}
      {error ? (
        <p className={f.error} role="alert">
          {(error as Error).message}
        </p>
      ) : null}
    </li>
  );
}

function InvitesPanel({ house, canManage }: { house: HouseDetail; canManage: boolean }) {
  const qc = useQueryClient();
  const invites = useQuery(houseInvitesQuery(house.id));
  const [days, setDays] = useState("7");
  const [uses, setUses] = useState(1);
  const [created, setCreated] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () => api<HouseInviteCreated>(`/houses/${house.id}/invites`, { method: "POST", body: { expiresInDays: Number(days), maxUses: uses } }),
    onSuccess: (r) => {
      setCreated(houseInviteLink(r.token));
      setCopied(null);
      void qc.invalidateQueries({ queryKey: houseKeys.invites(house.id) });
    },
  });
  const revoke = useMutation({
    mutationFn: (invite: HouseInvite) => api(`/houses/${house.id}/invites/${invite.id}`, { method: "DELETE" }),
    onSettled: () => void qc.invalidateQueries({ queryKey: houseKeys.invites(house.id) }),
  });
  const copy = async (link: string) => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied("Link copiato: mandalo solo a chi deve entrare.");
    } catch {
      setCopied("Non riusciamo a copiare da qui: seleziona il link a mano.");
    }
  };
  const full = house.members.length >= house.maxMembers;

  return (
    <section className={styles.panel} aria-labelledby="invites">
      <h2 id="invites" className={styles.panelTitle}>
        Invita qualcuno
      </h2>
      {full ? (
        <p className={styles.panelLead}>La casa è piena ({house.maxMembers} persone): per invitare qualcuno deve prima uscire qualcun altro.</p>
      ) : (
        <>
          <p className={styles.panelLead}>
            Chi apre il link entra con il suo account. Con più usi si può inoltrare: per una persona sola, lascia un uso.
          </p>
          <form
            className={styles.inline}
            onSubmit={(e) => {
              e.preventDefault();
              create.mutate();
            }}
          >
            <Select
              label="Vale per"
              value={days}
              onChange={setDays}
              options={[
                { value: "1", label: "1 giorno" },
                { value: "7", label: "7 giorni" },
                { value: "30", label: "30 giorni" },
              ]}
            />
            <Stepper label="Usi" value={uses} min={1} max={5} onChange={setUses} unit={(n) => (n === 1 ? "persona" : "persone")} />
            <Button type="submit" className="fill-narrow" disabled={create.isPending}>
              {create.isPending ? "Creo il link…" : "Crea il link"}
            </Button>
          </form>
        </>
      )}
      {create.isError ? <ErrorState error={create.error} /> : null}
      {created ? (
        <div className={styles.linkBox}>
          <p className={styles.meta}>Il link si vede solo adesso: noi teniamo solo un'impronta, non il link. Se lo perdi, creane un altro.</p>
          <span className={styles.linkText}>{created}</span>
          <div>
            <Button variant="secondary" className="fill-narrow" onClick={() => void copy(created)}>
              Copia il link
            </Button>
          </div>
          {copied ? (
            <p className={f.hint} role="status">
              {copied}
            </p>
          ) : null}
        </div>
      ) : null}

      {invites.data && invites.data.length > 0 ? (
        <>
          <h3 className={`${styles.panelTitle} ${styles.subTitle}`}>Link ancora validi</h3>
          <ul className={styles.invites}>
            {invites.data.map((inv) => (
              <li key={inv.id} className={styles.inviteRow}>
                <span>
                  <strong>{inv.mine ? "Tuo" : `Di ${inv.createdByName}`}</strong>
                  <span className={styles.meta}>
                    {" "}
                    · {inv.usesLeft === 1 ? "1 uso rimasto" : `${inv.usesLeft} usi rimasti`} · {expiryLabel(inv.expiresAt)}
                  </span>
                </span>
                {canManage || inv.mine ? (
                  <Button variant="secondary" disabled={revoke.isPending} onClick={() => revoke.mutate(inv)}>
                    Revoca
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {revoke.isError ? (
        <p className={f.error} role="alert">
          {(revoke.error as Error).message}
        </p>
      ) : null}
    </section>
  );
}

function SettingsPanel({ house }: { house: HouseDetail }) {
  const put = usePutHouse();
  const qc = useQueryClient();
  // What you're typing; null shows the house's name. No remount on a new version (that would
  // drop the focus of the switch just pressed), and a refresh never overwrites your typing.
  const [draft, setDraft] = useState<string | null>(null);
  const name = draft ?? house.name;
  const nameId = useId();
  const hintId = useId();
  const patch = useMutation({
    mutationFn: (body: { name?: string; settings?: { membersCanInvite: boolean } }) =>
      api<HouseDetail>(`/houses/${house.id}`, { method: "PATCH", body: { ...body, expectedVersion: house.version } }),
    onSuccess: (h, body) => {
      put(h);
      if (body.name !== undefined) setDraft(null);
      void qc.invalidateQueries({ queryKey: houseKeys.invites(house.id) });
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409) void qc.invalidateQueries({ queryKey: houseKeys.one(house.id) });
    },
  });
  const rename = (e: FormEvent) => {
    e.preventDefault();
    if (!patch.isPending && name.trim() && name.trim() !== house.name) patch.mutate({ name: name.trim() });
  };
  return (
    <section className={styles.panel} aria-labelledby="settings">
      <h2 id="settings" className={styles.panelTitle}>
        Impostazioni
      </h2>
      <form className={styles.inline} onSubmit={rename}>
        <div className={f.field}>
          <label htmlFor={nameId} className={f.label}>
            Nome della casa
          </label>
          <input id={nameId} className={f.input} value={name} maxLength={60} onChange={(e) => setDraft(e.target.value)} />
        </div>
        {/* aria-disabled, not disabled: once renamed the button keeps focus instead of dropping it. */}
        <Button type="submit" variant="secondary" className="fill-narrow" aria-disabled={!name.trim() || name.trim() === house.name || patch.isPending || undefined}>
          Rinomina
        </Button>
      </form>
      <div>
        <label className={styles.switch}>
          <input
            type="checkbox"
            role="switch"
            checked={house.settings.membersCanInvite}
            // aria-disabled, not disabled: the switch keeps focus while the change is saved.
            aria-disabled={patch.isPending || undefined}
            aria-describedby={hintId}
            onChange={() => {
              if (!patch.isPending) patch.mutate({ settings: { membersCanInvite: !house.settings.membersCanInvite } });
            }}
          />
          <span className={styles.track} aria-hidden="true" />
          Anche gli altri possono invitare
        </label>
        <p id={hintId} className={f.hint}>
          {house.settings.membersCanInvite
            ? "Tutti in casa possono creare link d'invito. Spegnendolo revochiamo subito i link creati da chi non amministra."
            : "Solo chi amministra crea i link d'invito."}
        </p>
      </div>
      {patch.isError ? (
        <p className={f.error} role="alert">
          {(patch.error as Error).message}
        </p>
      ) : null}
    </section>
  );
}

/** «Copia tra le mie» before leaving (§6.2): copies, the house loses nothing. */
function CopyBeforeLeaving({ houseId }: { houseId: string }) {
  const qc = useQueryClient();
  const pantries = useQuery(housePantriesQuery(houseId));
  const lists = useQuery(houseListsQuery(houseId));
  const [done, setDone] = useState<Record<string, boolean>>({});
  const keys = useRef(new Map<string, string>());
  const keyFor = (id: string) => {
    if (!keys.current.has(id)) keys.current.set(id, newIdempotencyKey());
    return keys.current.get(id)!;
  };
  const copy = useMutation({
    mutationFn: ({ kind, id }: { kind: "pantry" | "list"; id: string }): Promise<unknown> =>
      kind === "pantry"
        ? api<PantryDetail>(`/pantries/${id}/copy`, { method: "POST", idempotencyKey: keyFor(id) })
        : api<ShoppingList>(`/shopping-lists/${id}/copy`, { method: "POST", idempotencyKey: keyFor(id) }),
    onSuccess: (_r, v) => {
      setDone((d) => ({ ...d, [v.id]: true }));
      void qc.invalidateQueries({ queryKey: v.kind === "pantry" ? queryKeys.pantries : queryKeys.lists });
    },
  });
  const items = [
    ...(pantries.data ?? []).map((p) => ({ kind: "pantry" as const, id: p.id, name: p.name })),
    ...(lists.data ?? []).filter((l) => l.status === "active").map((l) => ({ kind: "list" as const, id: l.id, name: l.name })),
  ];
  if (items.length === 0) return null;
  return (
    <div className={styles.stack}>
      <p className={f.hint}>Prima di uscire puoi copiare tra le tue la dispensa e le liste aperte della casa. Sono copie: la casa non perde niente.</p>
      <ul className={styles.invites}>
        {items.map((it) => (
          <li key={it.id} className={styles.inviteRow}>
            <span>
              <Icon as={it.kind === "pantry" ? Refrigerator : ListChecks} size={18} /> {it.name}
            </span>
            <Button variant="secondary" disabled={done[it.id] || copy.isPending} onClick={() => copy.mutate(it)}>
              {done[it.id] ? "Copiata" : "Copia tra le mie"}
            </Button>
          </li>
        ))}
      </ul>
      {copy.isError ? (
        <p className={f.error} role="alert">
          {(copy.error as Error).message}
        </p>
      ) : null}
    </div>
  );
}

function LeavePanel({ house }: { house: HouseDetail }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [successor, setSuccessor] = useState("");
  const others = house.members.filter((m) => !m.isMe);
  const last = others.length === 0;
  const lastAdmin = house.me.role === "admin" && !house.me.implicitManager && others.every((m) => m.role !== "admin");
  const needsSuccessor = !last && lastAdmin;
  const leave = useMutation({
    mutationFn: () =>
      api<{ deleted: boolean }>(`/houses/${house.id}/leave`, { method: "POST", body: { successorMemberId: successor || null, deleteHouse: last } }),
    onSuccess: () => {
      qc.removeQueries({ queryKey: houseKeys.one(house.id) });
      void qc.invalidateQueries({ queryKey: houseKeys.all });
      void qc.invalidateQueries({ queryKey: queryKeys.pantries });
      void qc.invalidateQueries({ queryKey: queryKeys.lists });
      void navigate("/casa", { replace: true });
    },
  });
  return (
    <section className={`${styles.panel} ${styles.danger}`} aria-labelledby="leave">
      <h2 id="leave" className={styles.panelTitle}>
        Esci dalla casa
      </h2>
      <p className={styles.panelLead}>
        Perdi subito l'accesso a dispense, liste e calendario della casa. Le tue cose personali restano tue.
      </p>
      {open ? (
        <form
          className={styles.stack}
          onSubmit={(e) => {
            e.preventDefault();
            leave.mutate();
          }}
        >
          <CopyBeforeLeaving houseId={house.id} />
          {last ? null : (
            <ul className={`${styles.shares} ${f.hint}`}>
              <li>Le ricette che avevi condiviso con la casa smettono di esserlo.</li>
              <li>Quello che hai scritto resta alla casa, con il tuo nome e «non è più in casa».</li>
              <li>I tuoi commenti sui pasti restano: se vuoi, eliminali prima di uscire, dopo non puoi più.</li>
              <li>Restano anche le opzioni che hai proposto: prima di uscire puoi ritirare solo quelle dei pasti ancora da decidere, e resta scritto che le avevi proposte.</li>
              <li>I tuoi «Mi va» restano con il tuo nome, ma non contano più.</li>
            </ul>
          )}
          {last ? (
            <p className={f.error}>Sei l'ultima persona: uscendo elimini la casa con dispense, liste e calendario. Non si può annullare.</p>
          ) : null}
          {needsSuccessor || (house.me.implicitManager && !last) ? (
            <Select
              label={needsSuccessor ? "Chi gestisce la casa dopo di te?" : "Chi gestisce la casa dopo di te? (facoltativo)"}
              value={successor}
              onChange={setSuccessor}
              options={[{ value: "", label: needsSuccessor ? "Scegli una persona…" : "Chi è in casa da più tempo" }, ...others.map((m) => ({ value: m.id, label: m.displayName }))]}
            />
          ) : null}
          <div className="fill-rows">
            <Button type="submit" variant="danger" disabled={leave.isPending || (needsSuccessor && !successor)}>
              {last ? "Esci ed elimina la casa" : "Esci dalla casa"}
            </Button>
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Annulla
            </Button>
          </div>
          {leave.isError ? <ErrorState error={leave.error} /> : null}
        </form>
      ) : (
        <div>
          <Button variant="danger" className="fill-narrow" onClick={() => setOpen(true)}>
            Voglio uscire
          </Button>
        </div>
      )}
    </section>
  );
}

function DeletePanel({ house }: { house: HouseDetail }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const remove = useMutation({
    mutationFn: () => api(`/houses/${house.id}`, { method: "DELETE" }),
    onSuccess: () => {
      qc.removeQueries({ queryKey: houseKeys.one(house.id) });
      void qc.invalidateQueries({ queryKey: houseKeys.all });
      void qc.invalidateQueries({ queryKey: queryKeys.lists });
      void navigate("/casa", { replace: true });
    },
  });
  return (
    <section className={`${styles.panel} ${styles.danger}`} aria-labelledby="delete-house">
      <h2 id="delete-house" className={styles.panelTitle}>
        Elimina la casa
      </h2>
      <p className={styles.panelLead}>Cancella per tutti dispense, liste, calendario, inviti e membri della casa. Lo storico personale di ognuno resta.</p>
      <div>
        <Button
          variant="danger"
          className="fill-narrow"
          disabled={remove.isPending}
          onClick={() => {
            if (window.confirm(`Eliminare «${house.name}» per tutti? Non si può annullare.`)) remove.mutate();
          }}
        >
          Elimina la casa
        </Button>
      </div>
      {remove.isError ? <ErrorState error={remove.error} /> : null}
    </section>
  );
}

/** «Liste di casa»: one piece of text for the button; on a phone only the first word shows. */
function HouseLink({ children }: { children: string }) {
  return (
    <span>
      {children}
      <span className={styles.ofHouse}> di casa</span>
    </span>
  );
}

function HousePageContent() {
  const { houseId = "" } = useParams();
  const me = useQuery(meQuery);
  const house = useQuery(houseQuery(houseId));
  if (house.isPending) return <Loading />;
  if (house.isError) {
    if (house.error instanceof ApiError && (house.error.status === 404 || house.error.status === 401)) return <NotFoundPage />;
    return <ErrorState error={house.error} onRetry={() => void house.refetch()} />;
  }
  const h = house.data;
  const canManage = h.me.role === "admin";
  const managers = h.members.filter((m) => m.manages).map((m) => (m.isMe ? "tu" : m.displayName));
  // Opening the house's lists or calendar also selects the house there (§3.3).
  const choose = () => {
    if (me.data) writePreference(`owner.${me.data.principalId}`, h.id);
  };

  return (
    <>
      <PageHeader title={h.name} lead={`${memberCountLabel(h.members.length)} su ${h.maxMembers} · gestisce la casa: ${managers.join(", ")}`}>
        <div className={styles.shortcuts}>
          {/* Links to the house's things: outlined, so the page's one main action stays «Crea il link». */}
          <ButtonLink to="/liste" variant="secondary" onClick={choose}>
            <Icon as={ListChecks} size={18} /> <HouseLink>Liste</HouseLink>
          </ButtonLink>
          <ButtonLink to={housePantryHref(h.id)} variant="secondary">
            <Icon as={Refrigerator} size={18} /> <HouseLink>Dispensa</HouseLink>
          </ButtonLink>
          <ButtonLink to={`/calendario?casa=${h.id}`} variant="secondary" onClick={choose}>
            <Icon as={CalendarDays} size={18} /> <HouseLink>Calendario</HouseLink>
          </ButtonLink>
        </div>
      </PageHeader>
      {h.me.implicitManager ? (
        <p className={f.notice} role="status">
          Nessuno amministra la casa, quindi la gestisci tu: sei qui da più tempo. Puoi nominare qualcuno amministratore.
        </p>
      ) : null}
      <div className={styles.columns}>
        <div className={styles.stack}>
          <section className={styles.panel} aria-labelledby="members">
            <h2 id="members" className={styles.panelTitle}>
              Chi c'è
            </h2>
            <ul className={styles.members}>
              {h.members.map((m) => (
                <MemberRow key={m.id} house={h} member={m} canManage={canManage} />
              ))}
            </ul>
            <p className={f.hint}>
              In casa tutti vedono e cambiano dispense, liste e calendario della casa. Le tue cose personali le vedi solo tu.
            </p>
            {h.me.canInvite ? null : <p className={f.hint}>I link d'invito li crea chi amministra la casa: chiedi a {managers.join(" o ")}.</p>}
            {canManage ? null : (
              <p className={f.hint}>
                Togliere qualcuno, nominare chi amministra, rinominare o eliminare la casa spetta a chi la gestisce: {managers.join(", ")}.
              </p>
            )}
          </section>
          {h.me.canInvite ? <InvitesPanel house={h} canManage={canManage} /> : null}
        </div>
        <div className={styles.stack}>
          {canManage ? <SettingsPanel house={h} /> : null}
          <LeavePanel house={h} />
          {canManage ? <DeletePanel house={h} /> : null}
        </div>
      </div>
    </>
  );
}

export function HousePage() {
  return (
    <AccountOnly title="Boh, casa" gate={GATES.houses}>
      <HousePageContent />
    </AccountOnly>
  );
}
