import { isPublicVisibility, type RecipeList, type RoomView } from "@boh/contracts";
import { useQuery } from "@tanstack/react-query";
import { type CSSProperties, useEffect, useState } from "react";
import { Link } from "react-router";
import { Button } from "../../components/ui/Button.tsx";
import { Disclosure } from "../../components/ui/Disclosure.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { pantriesQuery, pantryDetailQuery } from "../../lib/queries.ts";
import { SignInHint } from "../account/AccountGate.tsx";
import { useAccess } from "../account/account.ts";
import f from "../forms.module.css";
import { OWN_PANTRY_HREF } from "../pantry/open.ts";
import { qtyLabel } from "../pricing/format.ts";
import { ConstraintsEditor, type ConstraintsDraft, draftOf, sameDraft, toConstraints } from "./ConstraintsEditor.tsx";
import { useRoomAction } from "./hooks.ts";
import styles from "./rooms.module.css";
import { TasteSwitch } from "./TasteSwitch.tsx";

function MyConstraints({ room }: { room: RoomView }) {
  const server = draftOf(room.me.constraints, room.ingredientNames);
  const [draft, setDraft] = useState<ConstraintsDraft>(server);
  const [saved, setSaved] = useState("");
  const save = useRoomAction(
    room.id,
    (d: ConstraintsDraft) => api<RoomView>(`/rooms/${room.id}/me/constraints`, { method: "PUT", body: { constraints: toConstraints(d) } }),
    () => setSaved("Vincoli salvati."),
  );
  const dirty = !sameDraft(draft, server);
  return (
    <div className={styles.stack}>
      <ConstraintsEditor legend="Cosa non mangi" value={draft} onChange={(d) => (setDraft(d), setSaved(""))} />
      {room.state === "voting" && dirty ? <p className={styles.warn}>Se cambiano i vincoli durante il voto, serve un nuovo round.</p> : null}
      {save.error ? (
        <p className={f.error} role="alert">
          {(save.error as Error).message}
        </p>
      ) : null}
      <div className={styles.inline}>
        {/* aria-disabled, not disabled: once saved the button keeps focus instead of dropping it. */}
        <Button
          variant="secondary"
          className="fill-narrow"
          aria-disabled={!dirty || save.isPending || undefined}
          onClick={() => {
            if (dirty && !save.isPending) save.mutate(draft);
          }}
        >
          Salva i vincoli
        </Button>
        <span role="status" className={styles.statusLine}>
          {saved}
        </span>
      </div>
    </div>
  );
}

/**
 * Copy chosen rows of one's own pantry into the room (spec §10.6). Nothing is
 * read from the pantry until the member ticks it here; others see only the
 * aggregated ingredients, never whose they are.
 */
function SharePantry({ room }: { room: RoomView }) {
  const pantries = useQuery(pantriesQuery);
  const [pantryId, setPantryId] = useState<string>("");
  const pantry = useQuery({ ...pantryDetailQuery(pantryId), enabled: pantryId !== "" });
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const save = useRoomAction(room.id, (body: { pantryId: string | null; lotIds: string[] }) =>
    api<RoomView>(`/rooms/${room.id}/me/shared-items`, { method: "PUT", body }),
  );
  const list = pantries.data ?? [];
  useEffect(() => {
    if (!pantryId && list.length === 1) setPantryId(list[0]!.id);
  }, [list, pantryId]);

  if (list.length === 0)
    return (
      <p className={f.hint}>
        Non hai dispense. Se vuoi dire cosa hai in casa, <Link to={OWN_PANTRY_HREF}>creane una</Link> e torna qui.
      </p>
    );
  const lots = (pantry.data?.lots ?? []).filter((l) => !l.expired && l.quantityState !== "absent");
  const mine = room.me.sharedItems;
  return (
    <div className={styles.stack}>
      {mine.length > 0 ? (
        <div>
          <p className={f.hint}>Stai condividendo:</p>
          <ul className={styles.tags}>
            {mine.map((i) => (
              <li key={i.id} className={styles.tag}>
                {i.name}
                {i.quantity ? ` · ${qtyLabel(i.quantity)}` : ""}
              </li>
            ))}
          </ul>
          <Button variant="quiet" onClick={() => save.mutate({ pantryId: null, lotIds: [] })} disabled={save.isPending}>
            Smetti di condividere
          </Button>
        </div>
      ) : null}
      {list.length > 1 ? (
        <Select
          label="Da quale dispensa"
          className={styles.field}
          value={pantryId}
          onChange={(v) => (setPantryId(v), setPicked(new Set()))}
          options={[{ value: "", label: "Scegli…" }, ...list.map((p) => ({ value: p.id, label: p.name }))]}
        />
      ) : null}
      {pantryId && pantry.data ? (
        lots.length === 0 ? (
          <p className={f.hint}>Questa dispensa è vuota.</p>
        ) : (
          <fieldset className={styles.plainFieldset}>
            <legend className={f.label}>Cosa metti a disposizione</legend>
            <ul className={styles.checkList}>
              {lots.map((l) => (
                <li key={l.id}>
                  <label className={f.radio}>
                    <input
                      type="checkbox"
                      checked={picked.has(l.id)}
                      onChange={(e) => {
                        const next = new Set(picked);
                        if (e.target.checked) next.add(l.id);
                        else next.delete(l.id);
                        setPicked(next);
                      }}
                    />
                    {l.ingredient.name}
                    {l.quantity ? <span className={styles.muted}> · {qtyLabel(l.quantity)}</span> : <span className={styles.muted}> · quantità non nota</span>}
                  </label>
                </li>
              ))}
            </ul>
            <div className={styles.inline}>
              <Button variant="secondary" className="fill-narrow" disabled={picked.size === 0 || save.isPending} onClick={() => save.mutate({ pantryId, lotIds: [...picked] }, { onSuccess: () => setPicked(new Set()) })}>
                Condividi {picked.size || ""} {picked.size === 1 ? "ingrediente" : "ingredienti"}
              </Button>
            </div>
            <p className={f.hint}>Ne copiamo solo nome e quantità di adesso. Valgono dal prossimo round.</p>
          </fieldset>
        )
      ) : null}
      {save.error ? (
        <p className={f.error} role="alert">
          {(save.error as Error).message}
        </p>
      ) : null}
    </div>
  );
}

/** One's own «Usa i miei gusti per i suggerimenti», saved at once (docs/algoritmi/consigli.md §6). */
function MyTaste({ room }: { room: RoomView }) {
  const save = useRoomAction(room.id, (useTaste: boolean) => api<RoomView>(`/rooms/${room.id}/me/taste`, { method: "PUT", body: { useTaste } }));
  const checked = save.isPending ? save.variables : room.me.useTaste;
  return (
    <div className={styles.stack}>
      <TasteSwitch checked={checked} pending={save.isPending} onChange={(next) => save.mutate(next)} />
      {save.error ? (
        <p className={f.error} role="alert">
          {(save.error as Error).message}
        </p>
      ) : null}
    </div>
  );
}

/** Private recipes become readable inside the room only when shared here (AC-43). */
function ShareRecipes({ room }: { room: RoomView }) {
  const own = useQuery({
    queryKey: ["recipes", "list", "mine=true"],
    queryFn: ({ signal }) => api<RecipeList>("/recipes?mine=true", { signal }),
    retry: (n, err) => !(err instanceof ApiError && err.status === 401) && n < 2,
  });
  const share = useRoomAction(room.id, (recipeId: string) => api<RoomView>(`/rooms/${room.id}/recipes`, { method: "POST", body: { recipeId } }));
  const unshare = useRoomAction(room.id, (versionId: string) => api<RoomView>(`/rooms/${room.id}/recipes/${versionId}`, { method: "DELETE" }));
  const mine = room.sharedRecipes.filter((r) => r.mine);
  const sharedIds = new Set(mine.map((r) => r.recipeId));
  const candidates = (own.data?.items ?? []).filter((r) => !isPublicVisibility(r.visibility) && !sharedIds.has(r.id));
  if (mine.length === 0 && candidates.length === 0) return <p className={f.hint}>Non hai ricette tue da condividere.</p>;
  return (
    <div className={styles.stack}>
      {mine.length > 0 ? (
        <ul className={styles.plainList}>
          {mine.map((r) => (
            <li key={r.recipeVersionId} className={styles.rowBetween} style={{ "--side-by-side": "19rem" } as CSSProperties}>
              <span>{r.title}</span>
              <Button variant="quiet" className="fill-narrow" onClick={() => unshare.mutate(r.recipeVersionId!)} disabled={unshare.isPending}>
                Non condividere più
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {candidates.length > 0 ? (
        <ul className={styles.plainList} aria-label="Le tue ricette private">
          {candidates.slice(0, 8).map((r) => (
            <li key={r.id} className={styles.rowBetween}>
              <span>{r.title}</span>
              <Button variant="secondary" onClick={() => share.mutate(r.id)} disabled={share.isPending}>
                Condividi
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {share.error || unshare.error ? (
        <p className={f.error} role="alert">
          {((share.error ?? unshare.error) as Error).message}
        </p>
      ) : null}
      <p className={f.hint}>Chi è nella stanza può leggerle finché resti dentro. Non diventano pubbliche.</p>
    </div>
  );
}

export function MyPanel({ room }: { room: RoomView }) {
  // Rooms are open to guests; pantries and own recipes need an account.
  const access = useAccess();
  return (
    <section className={styles.mine} aria-labelledby="mine-room-title">
      <h2 id="mine-room-title" className={styles.panelTitle}>
        Per te
      </h2>
      <div>
        <Disclosure title="Diete e ingredienti da evitare">
          <MyConstraints room={room} />
        </Disclosure>
        <Disclosure title="I tuoi gusti">
          {access === "account" ? <MyTaste room={room} /> : <SignInHint>Per usare quello che ti è piaciuto nei suggerimenti della stanza serve un account.</SignInHint>}
        </Disclosure>
        <Disclosure title="Cosa hai in casa">
          {access === "account" ? (
            <SharePantry room={room} />
          ) : (
            <SignInHint>Per mettere a disposizione qualcosa dalla tua dispensa serve un account.</SignInHint>
          )}
        </Disclosure>
        <Disclosure title="Le tue ricette">
          {access === "account" ? (
            <ShareRecipes room={room} />
          ) : (
            <SignInHint>Per far leggere alla stanza una ricetta tua serve un account.</SignInHint>
          )}
        </Disclosure>
      </div>
    </section>
  );
}
