import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Preferences, Theme } from "@boh/contracts";
import { useId, useState } from "react";
import { Button, ButtonAnchor, ButtonLink } from "../../components/ui/Button.tsx";
import { PageHeader, Reading } from "../../components/ui/Page.tsx";
import { ErrorState } from "../../components/ui/Status.tsx";
import { api } from "../../lib/api.ts";
import { meQuery, queryKeys } from "../../lib/queries.ts";
import { applyTheme, readTheme } from "../../lib/theme.ts";
import f from "../forms.module.css";
import { useProviderName } from "../account/account.ts";
import { AccountPanel } from "../account/AccountUI.tsx";
import { GUEST_NOTICE } from "../pantry/PantriesPage.tsx";
import { AiKeySection } from "./AiKeySection.tsx";
import { DietarySection } from "./DietarySection.tsx";

const longDate = (iso: string) => new Date(iso).toLocaleDateString("it-IT", { dateStyle: "long" });

const THEMES: [Theme, string][] = [
  ["system", "Come il dispositivo"],
  ["dark", "Scuro"],
  ["light", "Chiaro"],
];

export function SettingsPage() {
  const qc = useQueryClient();
  const me = useQuery(meQuery);
  const providerName = useProviderName();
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
    <Reading>
      <PageHeader title="Boh, impostazioni" />
      <AccountPanel />
      <fieldset className={f.fieldset}>
        <legend className={f.label}>Tema</legend>
        {THEMES.map(([value, label]) => (
          <label key={value} className={f.radio}>
            <input type="radio" name="theme" value={value} checked={theme === value} onChange={() => onTheme(value)} />
            {label}
          </label>
        ))}
      </fieldset>

      <DietarySection />

      <AiKeySection />

      {me.data?.kind === "operator" ? (
        <section aria-labelledby="operator-title">
          <h2 id="operator-title" className={f.sectionTitle}>
            Operatrice
          </h2>
          <p>Gestisci i nomi non riconosciuti, i sinonimi proposti, gli alimenti in attesa e le correzioni sulle ricette pubbliche.</p>
          <div className={f.actions}>
            <ButtonLink variant="secondary" to="/operatore/catalogo">
              Coda del catalogo
            </ButtonLink>
          </div>
        </section>
      ) : null}

      <h2 className={f.sectionTitle}>I tuoi dati</h2>
      {me.data ? (
        <>
          {me.data.kind === "guest" ? (
            <>
              <p>{GUEST_NOTICE}</p>
              <p className={f.hint}>
                Sessione ospite valida fino al {longDate(me.data.expiresAt)} se non torni prima: ogni visita la rinnova.
              </p>
            </>
          ) : (
            <>
              <p>I tuoi dati sono salvati sul servizio e legati al tuo account: li ritrovi accedendo con {providerName} da qualsiasi dispositivo.</p>
              <p className={f.hint}>
                Conserviamo l&apos;account finché lo usi. Se non accedi per molto tempo (di norma due anni) lo cancelliamo, con tutti i dati. Su questo
                browser resti dentro fino al {longDate(me.data.expiresAt)} se non torni prima.
              </p>
            </>
          )}
          <div className={f.actions} style={{ marginTop: "var(--space-3)" }}>
            <ButtonAnchor variant="secondary" className="fill-narrow" href="/api/v1/me/export" download="boh-fame-export.json">
              Scarica i tuoi dati (JSON)
            </ButtonAnchor>
          </div>
          <h3 className={f.sectionTitle}>Cancella tutto</h3>
          <p>
            {me.data.kind === "guest"
              ? "Elimina dispense, preferenze e sessione da questo servizio. Non si può annullare."
              : `Elimina l'account, il collegamento con ${providerName} e tutti i dati: dispense, preferiti, ricette. Non si può annullare.`}
          </p>
          <label className={f.radio} htmlFor={confirmId}>
            <input id={confirmId} type="checkbox" checked={confirmDelete} onChange={(e) => setConfirmDelete(e.target.checked)} />
            Ho capito, voglio cancellare i miei dati
          </label>
          <Button variant="danger" className="fill-narrow" disabled={!confirmDelete || deleteAll.isPending} onClick={() => deleteAll.mutate()}>
            {me.data.kind === "guest" ? "Cancella i miei dati" : "Cancella account e dati"}
          </Button>
          {deleteAll.isError ? <ErrorState error={deleteAll.error} /> : null}
        </>
      ) : deleteAll.isSuccess ? (
        <p role="status">Fatto: i tuoi dati sono stati cancellati.</p>
      ) : (
        <p className={f.hint}>Non hai ancora salvato niente: nessun dato personale è conservato sul servizio.</p>
      )}
    </Reading>
  );
}
