import type { IngredientRef, IngredientResolution, IngredientResolveResponse, ProposedIngredientResponse, ProposeIngredientRequest } from "@boh/contracts";
import { CatalogLimits } from "@boh/contracts";
import { normalizeIngredientName } from "@boh/domain";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { quoted } from "../../features/foods/copy.ts";
import f from "../../features/forms.module.css";
import { api, ApiError } from "../../lib/api.ts";
import { cap } from "../../lib/text.ts";
import { Button } from "../ui/Button.tsx";
import { Window, WindowActions } from "../ui/Window.tsx";
import styles from "./NewFoodWindow.module.css";

const sameName = (a: string, b: string) => normalizeIngredientName(a) === normalizeIngredientName(b);

/** The foods we already have that this name may be: the one it is read as first. */
const similarTo = ({ ingredient, candidates }: IngredientResolution): IngredientRef[] =>
  ingredient ? [ingredient, ...candidates.filter((c) => c.id !== ingredient.id)] : candidates;

/**
 * A food of one's own, private until the operator takes it into everyone's catalogue
 * (docs/algoritmi/alimenti.md §3.4). The foods with a name like this one are shown first: adding
 * another is then a choice, and with the very same name it can't be done.
 * `onUse`: the place that opened it can take one of those; without it they are only named.
 */
export function NewFoodWindow({ name: opening = "", onAdded, onUse, onClose }: {
  name?: string;
  onAdded: (food: IngredientRef) => void;
  onUse?: (food: IngredientRef) => void;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const ids = { name: useId(), hint: useId(), error: useId(), similar: useId() };
  const [name, setName] = useState(() => opening.trim().slice(0, CatalogLimits.ingredientName));
  const [tried, setTried] = useState(false);
  const similarRef = useRef<HTMLElement>(null);
  const written = name.trim();
  const save = useMutation({
    /** The food made, or the ones to look at before making it. */
    mutationFn: async (anyway: boolean): Promise<{ made: IngredientRef } | { similar: IngredientRef[] }> => {
      const look = async () => {
        const { items } = await api<IngredientResolveResponse>("/ingredients/resolve", { method: "POST", body: { names: [written] } });
        return items[0] ? similarTo(items[0]) : [];
      };
      if (!anyway) {
        const similar = await look();
        if (similar.length > 0) return { similar };
      }
      try {
        const { id, name: made } = await api<ProposedIngredientResponse>("/ingredients/proposals", { method: "POST", body: { name: written } satisfies ProposeIngredientRequest });
        return { made: { id, name: made } };
      } catch (error) {
        // Added meanwhile from another page: it is the one to use.
        const similar = error instanceof ApiError && error.code === "INGREDIENT_EXISTS" ? await look() : [];
        if (similar.length > 0) return { similar };
        throw error;
      }
    },
    onSuccess: (done) => {
      if (!("made" in done)) return;
      // Searches, recipe lines and one's own foods: each may now find it.
      void qc.invalidateQueries({ queryKey: ["ingredients"] });
      onAdded(done.made);
    },
  });
  const similar = save.data && "similar" in save.data ? save.data.similar : [];
  const same = similar.find((food) => sameName(food.name, written));
  const shown = same ? [same] : similar;
  const busy = save.isPending;
  const tooShort = tried && normalizeIngredientName(written).length < 2;
  useEffect(() => {
    if (similar.length > 0) similarRef.current?.focus();
  }, [similar]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    // The window is drawn elsewhere, but React's events still reach the form that opened it.
    e.stopPropagation();
    setTried(true);
    if (busy || same || normalizeIngredientName(written).length < 2) return;
    save.mutate(similar.length > 0);
  };

  return (
    <Window title="Aggiungi un alimento" busy={busy} onClose={onClose}>
      <form className={styles.form} noValidate onSubmit={submit} onChange={(e) => e.stopPropagation()}>
        <div className={f.field}>
          <label htmlFor={ids.name} className={f.label}>
            Nome
          </label>
          <input
            id={ids.name}
            className={f.input}
            value={name}
            maxLength={CatalogLimits.ingredientName}
            autoComplete="off"
            // Food names are written small («farro»): the pages give them their capital.
            autoCapitalize="none"
            // Already written: on a phone the keyboard would only cover the buttons.
            autoFocus={!opening}
            readOnly={busy}
            aria-invalid={tooShort || undefined}
            aria-describedby={`${ids.hint}${tooShort ? ` ${ids.error}` : ""}`}
            onChange={(e) => {
              setName(e.target.value);
              setTried(false);
              save.reset();
            }}
          />
          {tooShort ? (
            <p id={ids.error} className={f.error} role="alert">
              Scrivi almeno 2 lettere.
            </p>
          ) : null}
          <p id={ids.hint} className={f.hint}>
            Lo usi subito, ma lo vedi solo tu. Se serve a tutti, lo mettiamo nel catalogo. Gli allergeni non li sappiamo: guarda l&apos;etichetta.
          </p>
        </div>
        {shown.length > 0 ? (
          <section ref={similarRef} tabIndex={-1} className={styles.similar} aria-labelledby={ids.similar}>
            <h3 id={ids.similar} className={styles.title}>
              {same ? "C'è già" : "Forse c'è già"}
            </h3>
            {onUse ? (
              <div className={styles.foods}>
                {shown.map((food) => (
                  <Button key={food.id} variant="secondary" disabled={busy} onClick={() => onUse(food)} aria-label={`Usa ${quoted(food)}`}>
                    {cap(food.name)}
                  </Button>
                ))}
              </div>
            ) : (
              <p className={styles.names}>{shown.map((food) => cap(food.name)).join(", ")}</p>
            )}
          </section>
        ) : null}
        {save.isError ? (
          <p className={f.error} role="alert">
            {save.error.message}
          </p>
        ) : null}
        <WindowActions>
          {same ? null : (
            <Button type="submit" aria-disabled={busy || undefined}>
              {busy ? "Aggiungo…" : shown.length > 0 ? "Aggiungi lo stesso" : "Aggiungi"}
            </Button>
          )}
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            {same ? "Chiudi" : "Annulla"}
          </Button>
        </WindowActions>
      </form>
    </Window>
  );
}
