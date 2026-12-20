import { CALENDAR_LIMITS } from "@boh/contracts";
import { atTableOn, type TableMember } from "./calendar.ts";

/**
 * «A tavola» of a house meal (docs/algoritmi/calendario.md §3.3, §6; condivisione.md §7.1,
 * §7.3): who is there, how many people a meal that follows the table has, and when the
 * warning «Qualcuno a tavola non può mangiarla» may show. Pure: the API reads the rows and
 * the constraints, these rules decide.
 */

export interface HouseTableMember extends TableMember {
  id: string;
}

/**
 * The members of a meal's day (in the house by then, not gone before) split into who is at
 * the table and who said «Non ci sono». An absence of someone who was not in the house that
 * day says nothing: they are in neither list.
 */
export function splitTable<M extends HouseTableMember>(members: readonly M[], absentIds: ReadonlySet<string>, date: string): { present: M[]; absent: M[] } {
  const present: M[] = [];
  const absent: M[] = [];
  for (const m of members) {
    if (!atTableOn(m, date)) continue;
    (absentIds.has(m.id) ? absent : present).push(m);
  }
  return { present, absent };
}

/**
 * The people of a meal that follows the table: members present plus guests, at most 50.
 * Nobody at the table (everyone said «Non ci sono») keeps the number it had: a recipe meal
 * always has people (§3.3, A.1), and putting someone back gives the count again.
 */
export function followedServings(present: number, guests: number, current: number): number {
  const n = present + guests;
  return n > 0 ? Math.min(CALENDAR_LIMITS.servingsMax, n) : current;
}

/**
 * An open meal still follows changes of the table (§3.3): from today on. Cooked and skipped
 * meals (step 7) will close too.
 */
export const mealIsOpen = (date: string, today: string): boolean => date >= today;

/** Someone at a table, as the warning sees them. */
export type Diner =
  /** The reader, at the table: `cannotEat` is their own detail («arachidi»), empty when fine. */
  | { kind: "me"; cannotEat: string[] }
  /** A guest the reader wrote: they know these needs already. */
  | { kind: "my_guest"; id: string; cannotEat: boolean }
  /** Another member, or a guest someone else wrote: the reader can't see what they can't eat. */
  | { kind: "hidden"; cannotEat: boolean };

export interface TableWarning {
  you: string[] | null;
  yourGuests: string[];
  someone: boolean;
}

/**
 * The warning «Qualcuno a tavola non può mangiarla» (§6, condivisione.md §7.1). The reader
 * sees their own detail and their own guests. For the others it says only «someone», and only
 * when at least two people whose needs the reader can't see are at the table: with one, it
 * would point at a person. A guest the reader wrote doesn't count among the two, since the
 * reader knows those needs already. null when there is nothing to say.
 */
export function tableWarning(diners: readonly Diner[]): TableWarning | null {
  let you: string[] | null = null;
  const yourGuests: string[] = [];
  let hidden = 0;
  let hiddenCannot = false;
  for (const d of diners) {
    if (d.kind === "me") you = d.cannotEat.length > 0 ? d.cannotEat : null;
    else if (d.kind === "my_guest") {
      if (d.cannotEat) yourGuests.push(d.id);
    } else {
      hidden++;
      if (d.cannotEat) hiddenCannot = true;
    }
  }
  const someone = hiddenCannot && hidden >= 2;
  return you || yourGuests.length > 0 || someone ? { you, yourGuests, someone } : null;
}
