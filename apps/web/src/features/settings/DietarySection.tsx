import type { Allergen, DietaryProfile, DietaryProfilePut, IngredientRef } from "@boh/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { AllergenChips, AvoidedIngredients } from "../../components/dietary/Dietary.tsx";
import { Button } from "../../components/ui/Button.tsx";
import { ErrorState } from "../../components/ui/Status.tsx";
import { api } from "../../lib/api.ts";
import { dietaryQuery, queryKeys } from "../../lib/queries.ts";
import { GATES } from "../account/AccountGate.tsx";
import { useAccess } from "../account/account.ts";
import styles from "../../components/dietary/Dietary.module.css";
import f from "../forms.module.css";
import { useArrival } from "./arrival.ts";
import settings from "./Settings.module.css";

type Draft = { allergens: Allergen[]; avoided: IngredientRef[] };
const draftOf = (p: DietaryProfile): Draft => ({ allergens: p.allergens, avoided: p.avoidedIngredients });
const key = (d: Draft) => `${[...d.allergens].sort().join()}|${d.avoided.map((i) => i.id).sort().join()}`;

/**
 * «Allergie e cibi che non mangi» (spec §9.7; docs/decisions.md): private to an
 * account. Recipes that contain them are never proposed; in the catalogue they
 * carry «Contiene: …». Guests read what an account adds; the sign-in link is the
 * account panel's, at the top of the same page.
 */
export function DietarySection() {
  const access = useAccess();
  const ref = useRef<HTMLElement>(null);
  useArrival(ref, "allergie", access !== "loading");
  return (
    <section ref={ref} className={settings.panel} aria-labelledby="allergie-title" id="allergie">
      <h2 id="allergie-title">Allergie e cibi che non mangi</h2>
      {access === "loading" ? null : access === "account" ? (
        <DietaryForm />
      ) : (
        // The account panel at the top of the page already has «Accedi»: one sign-in link per page.
        <p className={f.hint}>{GATES.dietary.text}</p>
      )}
    </section>
  );
}

function DietaryForm() {
  const qc = useQueryClient();
  const profile = useQuery(dietaryQuery);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saved, setSaved] = useState(false);
  const save = useMutation({
    mutationFn: (d: Draft) =>
      api<DietaryProfile>("/me/dietary", { method: "PUT", body: { allergens: d.allergens, avoidedIngredientIds: d.avoided.map((i) => i.id) } satisfies DietaryProfilePut }),
    onSuccess: (p) => {
      qc.setQueryData(queryKeys.dietary, p);
      setDraft(null);
      setSaved(true);
      // Cards, proposals and estimates carry the check: read them again.
      void qc.invalidateQueries({ queryKey: queryKeys.recipes });
      void qc.invalidateQueries({ queryKey: queryKeys.search });
      void qc.invalidateQueries({ queryKey: queryKeys.cookingRecords });
    },
  });
  // Quiet while loading: the page around it is already there.
  if (profile.isPending) return null;
  if (profile.isError) return <ErrorState error={profile.error} onRetry={() => void profile.refetch()} />;
  const server = draftOf(profile.data);
  const value = draft ?? server;
  const dirty = key(value) !== key(server);
  const edit = (d: Draft) => {
    setDraft(d);
    setSaved(false);
  };
  return (
    <form
      className={styles.form}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (dirty && !save.isPending) save.mutate(value);
      }}
    >
      <p>
        Le ricette che li contengono non te le proponiamo in «Boh, scegli tu» e nella ruota; nel catalogo le vedi con l&apos;avviso «Contiene». Quando
        apri o entri in una stanza di gruppo partono da qui, e lì li puoi cambiare solo per quella stanza.
      </p>
      <AllergenChips legend="Allergie e intolleranze" value={value.allergens} onChange={(allergens) => edit({ ...value, allergens })} />
      <AvoidedIngredients label="Non mangio…" value={value.avoided} onChange={(avoided) => edit({ ...value, avoided })} />
      <p className={f.hint}>
        Ci basiamo sugli ingredienti scritti nelle ricette: se uno non lo riconosciamo, la ricetta resta «da controllare», mai sicura. Non è una
        garanzia medica: per un&apos;allergia seria leggi sempre le etichette.
      </p>
      {save.isError ? <ErrorState error={save.error} /> : null}
      <div className={styles.save}>
        {/* aria-disabled, not disabled: once saved the button keeps focus instead of dropping it. */}
        <Button type="submit" className="fill-narrow" aria-disabled={!dirty || save.isPending || undefined}>
          {save.isPending ? "Salvo…" : "Salva"}
        </Button>
        <span aria-live="polite" className={f.hint}>
          {saved && !dirty ? "Salvato." : ""}
        </span>
      </div>
    </form>
  );
}
