import { useState } from "react";
import { Navigate, useLocation, useSearchParams } from "react-router";
import { PageHeader } from "../../components/ui/Page.tsx";
import { Empty, ErrorState, Loading } from "../../components/ui/Status.tsx";
import { usePreference } from "../../lib/preferences.ts";
import { AccountOnly, GATES } from "../account/AccountGate.tsx";
import { houseLabel, useAllPantries } from "../houses/data.ts";
import { NewPantryForm } from "./NewPantryForm.tsx";
import { pantryToOpen } from "./open.ts";
import { type Arrival, DeletedNotice, pantryPlaces, PantrySwitcher, useArrival } from "./PantryTop.tsx";

export const GUEST_NOTICE =
  "Sei ospite: cerchi ricette, vedi i costi nei negozi pubblici e giochi nei gruppi da questo browser. Dispense, liste, preferiti e ricette tue servono un account.";

/** Not «Casa»: next to a house's it would read as the house's. */
const FIRST_NAME = "Dispensa";

/**
 * `/dispense` is not a page to stop at: it opens a pantry, and stays only to make the first one.
 * `?casa=<id>` and `?mia` ask for a house's or for one's own.
 */
function PantriesPageContent() {
  const all = useAllPantries();
  const [params] = useSearchParams();
  const { search } = useLocation();
  const [last] = usePreference("lastPantryId");
  const [inUse] = usePreference("pantryId");
  const arrival = useArrival();
  const [stayed, setStayed] = useState(false);

  const casa = params.get("casa");
  // A house one is not in counts for nothing: any pantry will do.
  const house = all.houses.find((h) => h.id === casa);
  const own = !house && params.has("mia");
  // It waits only for what the answer depends on. Waiting for a house that keeps failing would also
  // take the form away: the form reads the lists too, and that asks the house again.
  const has = (id: string | null) => all.items.some((p) => p.id === id);
  const settled = house
    ? all.without.includes(house) || all.items.some((p) => p.houseId === house.id)
    : casa === null &&
      (own ? all.ownReady : !arrival?.tried && (has(last) || (last === null && (has(inUse) || (inUse === null && all.items.some((p) => p.houseId === null))))));
  if (!all.ready && !settled) return <Loading />;
  const asked = house ? all.items.filter((p) => p.houseId === house.id) : own ? all.items.filter((p) => p.houseId === null) : all.items;
  // One already found missing on the way here only if there is no other, and then it says so itself.
  const chosen = pantryToOpen(asked.filter((p) => !arrival?.tried?.includes(p.id)), { last, inUse });
  const open = chosen ?? asked[0];
  // It may be one of the houses that could not be read: not somebody else's pantry in its place.
  const unsure = casa !== null && !house && all.error !== null;
  // The form was on screen and its pantry is now in the list (or another member made it): what had
  // the focus is gone, and this may leave before the form's own way there does.
  if (open && !unsure) {
    const state: Arrival = { ...(arrival ?? (stayed ? { arrived: true } : {})) };
    if (chosen) state.chosen = `/dispense${search}`;
    if (asked === all.items && all.error !== null && last !== null && last !== open.id) state.standIn = true;
    return <Navigate to={`/dispense/${open.id}`} replace state={state} />;
  }
  if (!stayed) setStayed(true);

  const header = <PageHeader title="Boh, dispensa" arrived={arrival?.arrived} />;
  // «You have none» only when that is what the server said.
  const error = own ? all.ownError : all.error;
  if (error && !(house && all.without.includes(house))) {
    return (
      <>
        {header}
        <ErrorState error={error} onRetry={all.retry} />
      </>
    );
  }
  // Or there may be: some are still on their way, or could not be read.
  const others = all.items.length > 0 || all.error !== null || !all.ready;
  return (
    <>
      {header}
      <DeletedNotice arrival={arrival} />
      {house || (own && others) ? <PantrySwitcher all={all} places={pantryPlaces(all, all.items, { houseId: house?.id })} /> : null}
      {house ? (
        <Empty key={house.id} title={`${houseLabel(house.name)} non ha ancora una dispensa`} art="pantry">
          <p>Creane una qui, e chi è in casa la vede e la aggiorna. Oppure apri una delle tue e scegli «Porta in casa» dal suo menu.</p>
          <NewPantryForm start={FIRST_NAME} houseId={house.id} replace />
        </Empty>
      ) : (
        <Empty title={others ? "Non hai ancora una dispensa tua" : "Ancora nessuna dispensa"} art="pantry">
          <p>Creane una e segna cosa hai in casa, anche solo «ce l'ho», senza quantità: quando ti facciamo la lista della spesa, non te lo facciamo ricomprare.</p>
          <NewPantryForm start={FIRST_NAME} houses={own ? [] : all.houses} replace />
        </Empty>
      )}
    </>
  );
}

/** Needs an account (docs/decisions.md, «Cosa serve l'account»); guests see the sign-in panel. */
export function PantriesPage() {
  return (
    <AccountOnly title="Boh, dispensa" gate={GATES.pantries}>
      <PantriesPageContent />
    </AccountOnly>
  );
}
