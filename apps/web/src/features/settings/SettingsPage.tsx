import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Preferences, Theme } from "@boh/contracts";
import { useId, useState } from "react";
import { Button, ButtonAnchor, ButtonLink } from "../../components/ui/Button.tsx";
import { PageHeader } from "../../components/ui/Page.tsx";
import { Segmented } from "../../components/ui/Segmented.tsx";
import { ErrorState } from "../../components/ui/Status.tsx";
import { api } from "../../lib/api.ts";
import { meQuery, ownFoodsQuery, queryKeys } from "../../lib/queries.ts";
import { applyTheme, readTheme } from "../../lib/theme.ts";
import f from "../forms.module.css";
import { useAccess, useProviderName } from "../account/account.ts";
import { AccountPanel } from "../account/AccountUI.tsx";
import { GUEST_NOTICE } from "../pantry/PantriesPage.tsx";
import { AiKeySection } from "./AiKeySection.tsx";
import { DietarySection } from "./DietarySection.tsx";
import styles from "./Settings.module.css";

const longDate = (iso: string) => new Date(iso).toLocaleDateString("it-IT", { dateStyle: "long" });

const THEMES: { value: Theme; label: string }[] = [
  { value: "system", label: "Come il dispositivo" },
  { value: "dark", label: "Scuro" },
  { value: "light", label: "Chiaro" },
];

/**
 * One panel per topic, wide like the other pages (docs/decisions.md, «Impostazioni, larghe e per
 * argomento»): who you are and how the site works, beside it what you don't eat; below, your data
 * and, on its own, deleting it.
 */
export function SettingsPage() {
  const qc = useQueryClient();
  const me = useQuery(meQuery);
  const access = useAccess();
  const ownFoods = useQuery({ ...ownFoodsQuery, enabled: access === "account" });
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

  const account = access !== "visitor";
  return (
    <>
      <PageHeader title="Boh, impostazioni" />
      <div className={styles.columns}>
        <div className={styles.column}>
          <AccountPanel />
          <section className={styles.panel} aria-labelledby="theme-title">
            <h2 id="theme-title">Tema</h2>
            <Segmented fill="words" label="Tema" name="theme" options={THEMES} value={theme} onChange={onTheme} />
          </section>
          {account ? <AiKeySection /> : null}
        </div>
        <div className={styles.column}>
          <DietarySection />
          {/* Only for whoever has some: the page would be empty for everyone else. */}
          {access === "account" && ownFoods.data?.foods.length ? (
            <section className={styles.panel} aria-labelledby="foods-title">
              <h2 id="foods-title">I tuoi alimenti</h2>
              <p>Se ne hai aggiunto uno due volte, puoi unirli.</p>
              <div className="fill-rows">
                <ButtonLink variant="secondary" to="/alimenti">
                  Apri i tuoi alimenti
                </ButtonLink>
              </div>
            </section>
          ) : null}
          {/* One line each for a guest: together they stand level with the sign-in beside them. */}
          {account ? null : <AiKeySection />}
        </div>

        {me.data?.kind === "operator" ? (
          <section className={`${styles.panel} ${styles.wide} ${styles.strip}`} aria-labelledby="operator-title">
            <h2 id="operator-title">Operatrice</h2>
            <p>Gestisci i nomi non riconosciuti, i sinonimi proposti, gli alimenti in attesa e le correzioni sulle ricette pubbliche.</p>
            <div className="fill-rows">
              <ButtonLink variant="secondary" to="/operatore/catalogo">
                Coda del catalogo
              </ButtonLink>
            </div>
          </section>
        ) : null}

        <section className={me.data ? styles.panel : `${styles.panel} ${styles.wide}`} aria-labelledby="data-title">
          <h2 id="data-title">I tuoi dati</h2>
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
                  <p>Sono salvati sul servizio, non su questo dispositivo.</p>
                  <p className={f.hint}>
                    Conserviamo l&apos;account finché lo usi. Se non accedi per molto tempo (di norma due anni) lo cancelliamo, con tutti i dati. Su
                    questo browser resti dentro fino al {longDate(me.data.expiresAt)} se non torni prima.
                  </p>
                </>
              )}
              <div className="fill-rows">
                <ButtonAnchor variant="secondary" href="/api/v1/me/export" download="boh-fame-export.json">
                  Scarica i tuoi dati (JSON)
                </ButtonAnchor>
              </div>
            </>
          ) : deleteAll.isSuccess ? (
            <p role="status">Fatto: i tuoi dati sono stati cancellati.</p>
          ) : (
            <p className={f.hint}>Non hai ancora salvato niente: nessun dato personale è conservato sul servizio.</p>
          )}
        </section>

        {me.data ? (
          <section className={styles.panel} aria-labelledby="delete-title">
            <h2 id="delete-title">Cancella tutto</h2>
            <p>
              {me.data.kind === "guest"
                ? "Elimina dispense, preferenze e sessione da questo servizio. Non si può annullare."
                : `Elimina l'account, il collegamento con ${providerName} e tutti i dati: dispense, preferiti, ricette. Non si può annullare.`}
            </p>
            <label className={f.radio} htmlFor={confirmId}>
              <input id={confirmId} type="checkbox" checked={confirmDelete} onChange={(e) => setConfirmDelete(e.target.checked)} />
              Ho capito, voglio cancellare i miei dati
            </label>
            <div className="fill-rows">
              <Button variant="danger" disabled={!confirmDelete || deleteAll.isPending} onClick={() => deleteAll.mutate()}>
                {me.data.kind === "guest" ? "Cancella i miei dati" : "Cancella account e dati"}
              </Button>
            </div>
            {deleteAll.isError ? <ErrorState error={deleteAll.error} /> : null}
          </section>
        ) : null}
      </div>
    </>
  );
}
