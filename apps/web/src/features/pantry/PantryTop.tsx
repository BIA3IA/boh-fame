import type { HouseSummary } from "@boh/contracts";
import { type ReactNode, useState } from "react";
import { useLocation, useNavigationType } from "react-router";
import { Button } from "../../components/ui/Button.tsx";
import { OpenInPlace } from "../../components/ui/OpenInPlace.tsx";
import { SegmentedLinks } from "../../components/ui/Segmented.tsx";
import f from "../forms.module.css";
import { houseLabel, type PantryChoice, type useAllPantries } from "../houses/data.ts";
import { NewPantryForm } from "./NewPantryForm.tsx";
import { housePantryHref, pantryLabels } from "./open.ts";
import styles from "./pantry.module.css";

/** Said by the page one leaves to the next one: the button pressed is gone, or a pantry is. */
export interface Arrival {
  arrived: true;
  deleted?: string;
}

/** Only on the way there: not on a reload, nor coming back with «Indietro». */
export function useArrival(): Arrival | null {
  const { state } = useLocation();
  const type = useNavigationType();
  return type === "POP" ? null : ((state as Arrival | null) ?? null);
}

/** After a deletion another pantry opens, which looks just like the one that is gone. */
export function DeletedNotice({ arrival }: { arrival: Arrival | null }) {
  return arrival?.deleted ? <p role="status" className={styles.deleted}>Hai eliminato «{arrival.deleted}».</p> : null;
}

/** Everywhere one can go from here: every pantry, and the houses that have none yet, to make it. */
export function pantryPlaces(all: Pick<ReturnType<typeof useAllPantries>, "houses" | "without">, items: readonly PantryChoice[], current: { pantryId?: string; houseId?: string }) {
  const labels = pantryLabels(items, all.houses);
  const link = (p: PantryChoice) => ({ to: `/dispense/${p.id}`, label: labels.get(p.id)!, current: p.id === current.pantryId });
  return [
    ...items.filter((p) => p.houseId === null).map(link),
    ...all.houses.flatMap((h) =>
      all.without.some((w) => w.id === h.id) && !items.some((p) => p.houseId === h.id)
        ? [{ to: housePantryHref(h.id), label: houseLabel(h.name), current: h.id === current.houseId }]
        : items.filter((p) => p.houseId === h.id).map(link),
    ),
    // Its house is not among one's own (yet): the page is open all the same.
    ...items.filter((p) => p.houseId !== null && !all.houses.some((h) => h.id === p.houseId)).map(link),
  ];
}

function NewPantry({ houses }: { houses: HouseSummary[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={styles.switcherNew} data-open={open || undefined}>
      <OpenInPlace label="Nuova dispensa" onOpenChange={setOpen}>
        {(close) => <NewPantryForm houses={houses} onCancel={close} />}
      </OpenInPlace>
    </div>
  );
}

/**
 * Under the title: whose pantry is on screen and the others to go to, with «Nuova dispensa» at the
 * end of the row. With nothing to choose from there is no choice, only the button.
 */
export function PantrySwitcher({
  all,
  places,
  at,
  alone,
}: {
  all: Pick<ReturnType<typeof useAllPantries>, "houses" | "error" | "retry">;
  places: ReturnType<typeof pantryPlaces>;
  /** The pantry on screen: another one closes the form. None where one is already being made. */
  at?: string;
  /** In place of the choice when this is the only pantry: with others beside it, the choice says whose it is. */
  alone?: ReactNode;
}) {
  return (
    <>
      <div className={styles.switcher}>
        {places.length > 1 ? (
          <div className={styles.switcherPlaces}>
            <SegmentedLinks label="Dispense" options={places} />
          </div>
        ) : (
          alone
        )}
        {at ? <NewPantry key={at} houses={all.houses} /> : null}
      </div>
      {all.error ? (
        <div className={styles.partial}>
          <p className={f.hint}>Non riusciamo a mostrarti tutte le dispense.</p>
          <Button variant="secondary" onClick={all.retry}>
            Riprova
          </Button>
        </div>
      ) : null}
    </>
  );
}
