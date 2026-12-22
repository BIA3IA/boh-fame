import type { CalendarSummary } from "@boh/contracts";
import { schema as s, type Database, type Tx } from "@boh/db";
import { and, asc, eq } from "drizzle-orm";
import { pantryVisible } from "../houses/access.ts";
import { AppError, notFound } from "../http/errors.ts";
import type { CalendarRow } from "./access.ts";

/**
 * Which pantry a calendar uses (docs/algoritmi/calendario.md §9.2), for «Ho cucinato», the
 * suggestions and «Fai la spesa». The same answer everywhere: the page never shows one and takes
 * from another.
 */

type Db = Database | Tx;

/** Written in `calendars.notice` and `shopping_lists.notice` when the pantry they used was of a house one left. */
export const PANTRY_LEFT_HOUSE = "pantry_left_house";

const columns = { id: s.pantries.id, name: s.pantries.name, houseId: s.pantries.houseId, houseName: s.houses.name };

/** A house calendar takes a pantry of that house, never someone's own; a personal one any the reader can see. */
const fits = (calendar: CalendarRow, pantry: { houseId: string | null }) => calendar.houseId === null || pantry.houseId === calendar.houseId;

/**
 * The chosen pantry, or the only one there is: a house's for its calendar, one's own for the
 * personal one. After leaving the house of the one it used, none until another is chosen.
 */
export async function calendarPantry(db: Db, principalId: string, calendar: CalendarRow): Promise<NonNullable<CalendarSummary["pantry"]> | null> {
  if (calendar.pantryId) {
    const [chosen] = await db
      .select(columns)
      .from(s.pantries)
      .leftJoin(s.houses, eq(s.houses.id, s.pantries.houseId))
      .where(and(eq(s.pantries.id, calendar.pantryId), pantryVisible(principalId)));
    if (chosen && fits(calendar, chosen)) return { ...chosen, chosen: true };
  }
  if (calendar.notice === PANTRY_LEFT_HOUSE) return null;
  const only = await db
    .select(columns)
    .from(s.pantries)
    .leftJoin(s.houses, eq(s.houses.id, s.pantries.houseId))
    .where(calendar.houseId ? eq(s.pantries.houseId, calendar.houseId) : eq(s.pantries.ownerPrincipalId, principalId))
    .orderBy(asc(s.pantries.id))
    .limit(2);
  return only.length === 1 ? { ...only[0]!, chosen: false } : null;
}

/**
 * A pantry this calendar may use: 404 when one can't see it, 422 when it is seen but not of the
 * calendar's house. `hold` keeps it from being deleted until the end of the transaction; the
 * calendar is already held, so the order is kept (condivisione.md A.4).
 */
export async function requireCalendarPantry(db: Db, principalId: string, calendar: CalendarRow, pantryId: string, hold = false): Promise<void> {
  const q = db.select({ houseId: s.pantries.houseId }).from(s.pantries).where(and(eq(s.pantries.id, pantryId), pantryVisible(principalId)));
  const [pantry] = hold ? await q.for("key share") : await q;
  if (!pantry) throw notFound();
  if (!fits(calendar, pantry)) {
    const message = "Per i pasti di casa serve una dispensa della casa.";
    throw new AppError(422, "VALIDATION_FAILED", message, { fieldErrors: { pantryId: [message] } });
  }
}
