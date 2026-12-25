import type { HouseSummary, Ownership, PantryDetail, PantrySummary } from "@boh/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Carrot, Copy, House, Pencil, Plus, Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { Link, useNavigate } from "react-router";
import { Button } from "../../components/ui/Button.tsx";
import { ActionMenu, type MenuAction } from "../../components/ui/Menu.tsx";
import { ErrorState } from "../../components/ui/Status.tsx";
import { Window, WindowActions } from "../../components/ui/Window.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { usePreference } from "../../lib/preferences.ts";
import { queryKeys } from "../../lib/queries.ts";
import f from "../forms.module.css";
import { houseKeys, houseLabel } from "../houses/data.ts";
import { CopyToMine, MoveToHouse } from "../houses/MoveCopy.tsx";
import { NewPantryForm } from "./NewPantryForm.tsx";
import { forgetPantry, markDeleted } from "./open.ts";
import type { Arrival } from "./PantryTop.tsx";
import styles from "./pantry.module.css";

type View = "rename" | "new" | "move" | "copy" | "delete";

/**
 * Everything about the pantry and not about the food: behind one «⋯» beside its name, each in a
 * window of its own (docs/design.md, «La dispensa»). Without `pantry` (it could not be read) one
 * can still make another. «I tuoi alimenti» is the only one that goes to a page: the foods one added
 * are of no pantry in particular, but here is where one meets them twice.
 */
export function PantryMenu({ pantry, houses }: { pantry: PantryDetail | undefined; houses: readonly HouseSummary[] }) {
  const [view, setView] = useState<View | null>(null);
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const close = () => setView(null);
  const ofHouse = pantry?.owner.kind === "house";
  const open = (id: View, label: string, icon: MenuAction["icon"]): MenuAction => ({ id, label, icon, onAction: () => setView(id) });
  const items = [
    ...(pantry ? [open("rename", "Rinomina", Pencil)] : []),
    open("new", "Nuova dispensa", Plus),
    ...(pantry && !ofHouse && houses.length > 0 ? [open("move", "Porta in casa", House)] : []),
    ...(ofHouse ? [open("copy", "Copia tra le mie", Copy)] : []),
    { id: "foods", label: "I tuoi alimenti", icon: Carrot, onAction: () => void navigate("/alimenti") },
    ...(pantry ? [open("delete", "Elimina dispensa", Trash2)] : []),
  ];
  return (
    <>
      <ActionMenu label="Altre azioni sulla dispensa" items={items} from="start" className={styles.menu!} />
      {view === "new" ? (
        <Window title="Nuova dispensa" busy={busy} onClose={close}>
          <NewPantryForm houses={houses} onBusy={setBusy} onCancel={close} />
        </Window>
      ) : null}
      {pantry && view === "rename" ? (
        <Window title="Rinomina" busy={busy} onClose={close}>
          <Rename pantry={pantry} onBusy={setBusy} onClose={close} />
        </Window>
      ) : null}
      {/* Once it is the house's there is nothing left to move: the window goes away by itself. */}
      {pantry && view === "move" && !ofHouse ? (
        <Window title="Porta in casa" onClose={close}>
          <MoveToHouse kind="pantry" id={pantry.id} name={pantry.name} titled={false} />
        </Window>
      ) : null}
      {pantry && view === "copy" && ofHouse ? (
        <Window title="Copia tra le mie" onClose={close}>
          <CopyToMine kind="pantry" id={pantry.id} name={pantry.name} titled={false} />
        </Window>
      ) : null}
      {pantry && view === "delete" ? (
        <Window title="Elimina dispensa" busy={busy} onClose={close}>
          <Delete pantry={pantry} onBusy={setBusy} onClose={close} />
        </Window>
      ) : null}
    </>
  );
}

function Rename({ pantry, onBusy, onClose }: { pantry: PantryDetail; onBusy: (busy: boolean) => void; onClose: () => void }) {
  const qc = useQueryClient();
  const nameId = useId();
  // What you're typing; null shows the pantry's name, so a refresh never overwrites your typing.
  const [draft, setDraft] = useState<string | null>(null);
  const name = draft ?? pantry.name;
  const rename = useMutation({
    mutationFn: (vars: { name: string; expectedVersion: number }) => api<PantrySummary>(`/pantries/${pantry.id}`, { method: "PATCH", body: vars }),
    onMutate: () => onBusy(true),
    onSettled: () => onBusy(false),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.pantry(pantry.id) });
      void qc.invalidateQueries({ queryKey: queryKeys.pantries });
      if (pantry.owner.kind === "house") void qc.invalidateQueries({ queryKey: houseKeys.pantries(pantry.owner.houseId) });
      onClose();
    },
  });
  const conflict = rename.error instanceof ApiError && rename.error.code === "VERSION_CONFLICT";
  return (
    <form
      className={styles.windowForm}
      onSubmit={(e) => {
        e.preventDefault();
        if (rename.isPending || !name.trim()) return;
        if (name.trim() === pantry.name) onClose();
        else rename.mutate({ name: name.trim(), expectedVersion: pantry.version });
      }}
    >
      {pantry.owner.kind === "house" ? <WhoseHouse owner={pantry.owner} /> : null}
      <div className={f.field}>
        <label htmlFor={nameId} className={f.label}>
          Nome
        </label>
        <input id={nameId} className={f.input} value={name} maxLength={80} autoComplete="off" onChange={(e) => setDraft(e.target.value)} />
      </div>
      {conflict ? (
        <div role="alert" className={styles.windowForm}>
          <p className={f.error}>La dispensa è stata modificata da un'altra scheda. Ricarica i dati e riprova.</p>
          <Button variant="secondary" onClick={() => void qc.invalidateQueries({ queryKey: queryKeys.pantry(pantry.id) }).then(() => rename.reset())}>
            Ricarica
          </Button>
        </div>
      ) : rename.isError ? (
        <ErrorState error={rename.error} />
      ) : null}
      <WindowActions>
        {/* aria-disabled, not disabled: the button keeps focus while the new name is saved. */}
        <Button type="submit" aria-disabled={rename.isPending || undefined}>
          {rename.isPending ? "Salvo…" : "Salva"}
        </Button>
        <Button variant="secondary" onClick={onClose} disabled={rename.isPending}>
          Annulla
        </Button>
      </WindowActions>
    </form>
  );
}

function Delete({ pantry, onBusy, onClose }: { pantry: PantryDetail; onBusy: (busy: boolean) => void; onClose: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [activePantry, setActivePantry] = usePreference("pantryId");
  const remove = useMutation({
    mutationFn: () => api<void>(`/pantries/${pantry.id}`, { method: "DELETE" }),
    onMutate: () => onBusy(true),
    onError: () => onBusy(false),
    onSuccess: async () => {
      if (activePantry === pantry.id) setActivePantry(null);
      forgetPantry(qc, pantry.id);
      // Another pantry opens in its place, or the page that makes the first one.
      await navigate("/dispense", { replace: true, state: { arrived: true, deleted: pantry.name } satisfies Arrival });
      markDeleted(qc, pantry.id);
      qc.removeQueries({ queryKey: queryKeys.pantry(pantry.id) });
    },
  });
  if (!pantry.canDelete) {
    return (
      <>
        <p>Una dispensa di casa la elimina chi gestisce la casa o chi l'ha creata.</p>
        <WindowActions>
          <Button variant="secondary" onClick={onClose}>
            Ho capito
          </Button>
        </WindowActions>
      </>
    );
  }
  return (
    <>
      <p>
        Eliminare «{pantry.name}»{pantry.owner.kind === "house" ? ` per tutta ${houseLabel(pantry.owner.houseName)}` : ""}, con tutto quello che c'è segnato? Non si può annullare.
      </p>
      {remove.isError ? <ErrorState error={remove.error} /> : null}
      <WindowActions>
        <Button variant="danger" aria-disabled={remove.isPending || undefined} onClick={() => (remove.isPending ? undefined : remove.mutate())}>
          {remove.isPending ? "Elimino…" : "Elimina"}
        </Button>
        <Button variant="secondary" onClick={onClose} disabled={remove.isPending}>
          Annulla
        </Button>
      </WindowActions>
    </>
  );
}

/** Inside a sentence, so a link and not a button (docs/design.md). */
export function WhoseHouse({ owner }: { owner: Extract<Ownership, { kind: "house" }> }) {
  return (
    <p className={styles.whose}>
      È di <Link to={`/casa/${owner.houseId}`}>{houseLabel(owner.houseName)}</Link>: chi è in casa la vede e la aggiorna.
    </p>
  );
}
