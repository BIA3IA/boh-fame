import { Limits, type ShoppingList } from "@boh/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Pencil } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { PageHeader } from "../../components/ui/Page.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { useOnline } from "../../lib/online.ts";
import { listQuery, queryKeys } from "../../lib/queries.ts";
import f from "../forms.module.css";
import { houseKeys } from "../houses/data.ts";
import styles from "./lists.module.css";

/** The title of the list, rewritten where it is: the pencil beside it, Enter saves, Esc leaves it as it was. */
export function ListTitle({ list, lead, children }: { list: ShoppingList; lead: ReactNode; children?: ReactNode }) {
  const qc = useQueryClient();
  const online = useOnline();
  const id = useId();
  /** The title it had when the pencil was pressed, and the one being written. */
  const [edit, setEdit] = useState<{ from: string; name: string } | null>(null);
  const pencil = useRef<HTMLButtonElement>(null);
  const rename = useMutation({
    mutationFn: async ({ from, name }: { from: string; name: string }) => {
      const send = (expectedVersion: number) => api<ShoppingList>(`/shopping-lists/${list.id}`, { method: "PATCH", body: { name, expectedVersion } });
      try {
        return await send(list.version);
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 409)) throw err;
        // Something else of the list moved meanwhile (a tick, new amounts): the title is still the one that was read.
        const now = await qc.fetchQuery({ ...listQuery(list.id), staleTime: 0 });
        if (now.name !== from) throw err;
        return send(now.version);
      }
    },
    onSuccess: (next) => {
      qc.setQueryData(queryKeys.list(list.id), next);
      void qc.invalidateQueries({ queryKey: queryKeys.lists, exact: true });
      if (next.owner.kind === "house") void qc.invalidateQueries({ queryKey: houseKeys.lists(next.owner.houseId) });
      setEdit(null);
    },
  });
  // The form takes the place of the pencil: when it goes, the focus comes back here.
  const wasEditing = useRef(false);
  const editing = edit !== null;
  useEffect(() => {
    if (wasEditing.current && !editing) pencil.current?.focus();
    wasEditing.current = editing;
  }, [editing]);
  const leave = () => {
    rename.reset();
    setEdit(null);
  };

  if (!edit) {
    return (
      <PageHeader
        title={list.name}
        subject={list.id}
        lead={lead}
        actionsBeside
        actions={
          <button ref={pencil} type="button" className={styles.pencil} aria-label="Cambia titolo" aria-expanded={false} onClick={() => setEdit({ from: list.name, name: list.name })}>
            <Icon as={Pencil} size={20} />
          </button>
        }
      >
        {children}
      </PageHeader>
    );
  }
  const name = edit.name.trim();
  return (
    <header className={styles.titleEdit}>
      <h1 className="visually-hidden">{list.name}</h1>
      <form
        className={styles.titleForm}
        onKeyDown={(e) => {
          if (e.key === "Escape" && !rename.isPending) leave();
        }}
        onSubmit={(e) => {
          e.preventDefault();
          if (!name || rename.isPending || !online) return;
          if (name === list.name) return leave();
          rename.mutate({ from: edit.from, name });
        }}
      >
        <div className={f.field}>
          <label htmlFor={id} className={f.label}>
            Titolo della lista
          </label>
          <input id={id} className={f.input} value={edit.name} maxLength={Limits.title} autoComplete="off" autoFocus onFocus={(e) => e.target.select()} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
        </div>
        <div className={styles.titleButtons}>
          {/* aria-disabled while saving: the button keeps the focus. */}
          <Button type="submit" disabled={!name || !online} aria-disabled={rename.isPending || undefined}>
            {rename.isPending ? "Salvo…" : "Salva"}
          </Button>
          <Button variant="secondary" disabled={rename.isPending} onClick={leave}>
            Annulla
          </Button>
        </div>
      </form>
      {rename.isError ? (
        <p className={f.error} role="alert">
          {(rename.error as Error).message}
        </p>
      ) : null}
    </header>
  );
}
