import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Preferences, Theme } from "@boh/contracts";
import { useId, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { PageHeader } from "../../components/ui/Page.tsx";
import { ErrorState } from "../../components/ui/Status.tsx";
import { api } from "../../lib/api.ts";
import { meQuery, queryKeys } from "../../lib/queries.ts";
import { applyTheme, readTheme } from "../../lib/theme.ts";
import f from "../forms.module.css";
import { GUEST_NOTICE } from "../pantry/PantriesPage.tsx";

const THEMES: [Theme, string][] = [
  ["system", "Come il dispositivo"],
  ["dark", "Scuro"],
  ["light", "Chiaro"],
];

export function SettingsPage() {
  const qc = useQueryClient();
  const me = useQuery(meQuery);
  const [theme, setTheme] = useState<Theme>(readTheme);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const confirmId = useId();

  const saveTheme = useMutation({
    mutationFn: (t: Theme) =>
      api<Preferences>("/me/preferences", { method: "PATCH", body: { theme: t, expectedVersion: me.data!.preferences.version } }),
    onSettled: () => void qc.invalidateQueries({ queryKey: queryKeys.me }),
  });

  const deleteAll = useMutation({
    mutationFn: () => api<void>("/me/data", { method: "DELETE", body: { confirm: true } }),
    onSuccess: () => {
      qc.clear();
      setConfirmDelete(false);
    },
  });

  const onTheme = (t: Theme) => {
    setTheme(t);
    applyTheme(t);
    // The browser copy wins for display; the server copy follows the session when there is one.
    if (me.data) saveTheme.mutate(t);
  };

  return (
    <>
      <PageHeader title="Impostazioni" />
      <fieldset className={f.fieldset}>
        <legend className={f.label}>Tema</legend>
        {THEMES.map(([value, label]) => (
          <label key={value} className={f.radio}>
            <input type="radio" name="theme" value={value} checked={theme === value} onChange={() => onTheme(value)} />
            {label}
          </label>
        ))}
      </fieldset>

      <h2>I tuoi dati</h2>
      {me.data ? (
        <>
          <p>{GUEST_NOTICE}</p>
          <p className={f.hint}>
            Sessione ospite valida fino al {new Date(me.data.expiresAt).toLocaleDateString("it-IT", { dateStyle: "long" })} se
            non torni prima: ogni visita la rinnova.
          </p>
          <div className={f.actions}>
            <a href="/api/v1/me/export" download="boh-fame-export.json" className={f.rowTitle}>
              Scarica i tuoi dati (JSON)
            </a>
          </div>
          <h3 className={f.sectionTitle}>Cancella tutto</h3>
          <p>Elimina dispense, preferenze e sessione da questo servizio. Non si può annullare.</p>
          <label className={f.radio} htmlFor={confirmId}>
            <input id={confirmId} type="checkbox" checked={confirmDelete} onChange={(e) => setConfirmDelete(e.target.checked)} />
            Ho capito, voglio cancellare i miei dati
          </label>
          <Button variant="danger" disabled={!confirmDelete || deleteAll.isPending} onClick={() => deleteAll.mutate()}>
            Cancella i miei dati
          </Button>
          {deleteAll.isError ? <ErrorState error={deleteAll.error} /> : null}
        </>
      ) : deleteAll.isSuccess ? (
        <p role="status">Fatto: i tuoi dati sono stati cancellati.</p>
      ) : (
        <p className={f.hint}>Non hai ancora salvato niente: nessun dato personale è conservato sul servizio.</p>
      )}
    </>
  );
}
