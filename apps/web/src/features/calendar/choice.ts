import type { CalendarDays, DecidedHow, Meal, MealDecision, MealOption, MealSlot, MealWheelDraw, MemberRef, OptionHistory, VoteCloseRule } from "@boh/contracts";
import { CALENDAR_LIMITS } from "@boh/contracts";
import { closeRuleFits, closingTime, deadlineFor, wheelSlices, zonedDate } from "@boh/domain";
import { queryOptions } from "@tanstack/react-query";
import { api } from "../../lib/api.ts";
import { authorLabel, gone } from "../houses/data.ts";
import { clockTime, dayInSentence, dayShort, SLOT_FEMININE, SLOT_LABEL, votesLabel, votesOutOf, weekdayOf } from "./data.ts";

/** What the pages say about a meal to be decided (docs/algoritmi/calendario-proposte.md §12). */

/** Under `calendars`, so whatever refreshes the week refreshes an open «Opzioni scartate» too. */
export const optionHistoryQuery = (mealId: string) =>
  queryOptions({
    queryKey: ["calendars", "option-history", mealId] as const,
    queryFn: ({ signal }) => api<OptionHistory>(`/meals/${encodeURIComponent(mealId)}/options/history`, { signal }),
    retry: (count, err) => !gone(err) && count < 2,
  });

export const optionsOf = (meal: Meal): MealOption[] => meal.vote?.options ?? [];

/** «1 opzione», «4 opzioni». */
export const optionsLabel = (n: number) => (n === 1 ? "1 opzione" : `${n} opzioni`);

/** Why an option can't be chosen: taken back by who shared it, or gone for everyone. */
export const optionUnavailable = (o: Pick<MealOption, "recipe">) => (o.recipe?.unavailable === "not_shared" ? "Ricetta non più condivisa con la casa" : "Ricetta non più disponibile");

/** The row in the week, under «Da decidere» (§12.1): «Carbonara · Vellutata · Risotto +1». */
export function optionsPreview(meal: Meal): string {
  const options = optionsOf(meal);
  if (options.length === 0) return meal.vote?.open && !meal.readOnly ? "Nessuna opzione: proponi qualcosa" : "Nessuna opzione";
  const more = options.length > 3 ? ` +${options.length - 3}` : "";
  return options.slice(0, 3).map((o) => o.title).join(" · ") + more;
}

const HOW: Record<Exclude<DecidedHow, "chosen">, string> = { vote: "Deciso col voto", wheel: "Ha deciso la ruota", deadline: "Deciso alla scadenza", deadline_wheel: "Pari alla scadenza: ha deciso la ruota" };

/** «Scelto da Bianca.», «Deciso col voto: 3 voti su 3.» under a decided meal (§12.3); nobody to name in one's own calendar. */
export function decidedLabel(d: Pick<MealDecision, "how" | "by"> & Partial<Pick<MealDecision, "tally">>): string {
  if (d.how !== "chosen") return `${HOW[d.how]}${d.tally && (d.how === "vote" || d.how === "deadline") ? `: ${votesOutOf(d.tally.votes, d.tally.members)}` : ""}.`;
  return d.by ? `Scelto da ${authorLabel(d.by)}.` : "Scelto tra le tue opzioni.";
}

/** Why one can't add another option, or null (§4.1, §12.2). */
export function addingProblem(meal: Meal): string | null {
  const options = optionsOf(meal);
  if (options.length >= CALENDAR_LIMITS.openOptionsPerMeal) return `Ci sono già ${CALENDAR_LIMITS.openOptionsPerMeal} opzioni: ritirane una o ${meal.houseId ? "scegliete" : "scegli"}.`;
  if (meal.houseId && options.filter((o) => o.mine).length >= CALENDAR_LIMITS.openOptionsPerPerson) {
    return `Hai già proposto ${CALENDAR_LIMITS.openOptionsPerPerson} opzioni: ritirane una per aggiungerne un'altra.`;
  }
  return null;
}

/** How many more options the reader can add now. */
export function roomForOptions(meal: Meal): number {
  const options = optionsOf(meal);
  const all = CALENDAR_LIMITS.openOptionsPerMeal - options.length;
  return Math.max(0, meal.houseId ? Math.min(all, CALENDAR_LIMITS.openOptionsPerPerson - options.filter((o) => o.mine).length) : all);
}

/** «Proponi un altro piatto» (§3.4): on a recipe or a free text, until the end of its day. */
export const canProposeAlternative = (meal: Meal, today: string) => (meal.kind === "recipe" || meal.kind === "free") && meal.date >= today;

/**
 * What goes away with a meal, for the question before «Elimina» (§7.3); empty: nothing to ask.
 * Comments keep their own words (calendario.md §4.4).
 */
export function deleteLines(meal: Meal): string[] {
  const lines: string[] = [];
  const open = optionsOf(meal).length;
  const comments = meal.comments?.count ?? 0;
  if (open > 0) lines.push(`C'è ${meal.houseId ? "un voto aperto" : "una scelta aperta"} con ${optionsLabel(open)}: sparisce con il pasto.`);
  if (meal.discardedCount > 0) lines.push("Le opzioni scartate spariscono con il pasto.");
  if (comments > 0) lines.push(comments === 1 ? "C'è 1 commento: sparisce con il pasto." : `Ci sono ${comments} commenti: spariscono con il pasto.`);
  const left = [...new Set((meal.leftovers ?? []).map((l) => weekdayOf(l.date)))];
  const others = lines.length > 0;
  if (left.length) lines.push(`Gli avanzi di ${new Intl.ListFormat("it").format(left)} restano senza pasto d'origine, e la spesa non li conta più.`);
  if (left.length && !others) lines.push("Con «Annulla» tornano collegati.");
  else if (lines.length) lines.push(open === 0 && !meal.discardedCount ? "Con «Annulla» tornano anche loro." : "Con «Annulla» torna tutto.");
  return lines;
}

/** Whether a copy must ask which options go along (§7.3): more than one may propose, or one that can't be chosen any more. */
export function copyNeedsChoice(meal: Meal): boolean {
  const options = optionsOf(meal);
  return options.length > copyMax(meal) || options.some((o) => !o.selectable);
}
/** What a copy takes until one says otherwise: the first ones that fit. */
export const copyDefault = (meal: Meal): string[] =>
  optionsOf(meal)
    .filter((o) => o.selectable)
    .slice(0, copyMax(meal))
    .map((o) => o.id);
/** Of the options ticked, the ones that can still go: one withdrawn meanwhile leaves the choice by itself. */
export const stillCopyable = (meal: Meal, ids: readonly string[]): string[] => ids.filter((id) => optionsOf(meal).some((o) => o.id === id && o.selectable));
export const copyMax = (meal: Meal) => (meal.houseId ? CALENDAR_LIMITS.openOptionsPerPerson : CALENDAR_LIMITS.openOptionsPerMeal);

// ---------------------------------------------------------------------------
// «Mi va» and the deadline (step 4b). An API of before, after an automatic rollback with the page
// open, sends neither votes nor rule: every function below then says there is nothing to show.
// ---------------------------------------------------------------------------

const countOf = (o: MealOption) => o.votes?.count ?? 0;

/** The one option ahead, or null (§5.4). */
export const leaderOf = (meal: Meal): MealOption | null => optionsOf(meal).find((o) => o.standing === "leading") ?? null;
export const isTied = (meal: Meal): boolean => optionsOf(meal).some((o) => o.standing === "tied");

/** «Giulia e Anna», «Bianca, Giulia e Anna». */
export const namesList = (names: readonly string[]): string => (names.length > 1 ? `${names.slice(0, -1).join(", ")} e ${names.at(-1)}` : (names[0] ?? ""));

/** «Tu», «Giulia (non c'è)», «Marco (non è più in casa)»: who said «Mi va», and whether it counts. */
export function voterLabel(v: MemberRef & { me?: boolean; counts?: boolean }): string {
  if (v.me) return v.counts === false ? "Tu (non ci sei)" : "Tu";
  return v.inHouse && v.counts === false ? `${authorLabel(v)} (non c'è)` : authorLabel(v);
}

/** «Risotto ha 3 voti, Vellutata 1. Scegliere Vellutata lo stesso?» (§5.5), or null when it doesn't go against the vote. */
export function againstVote(meal: Meal, option: MealOption): string | null {
  const others = optionsOf(meal).filter((o) => o.selectable && o.id !== option.id);
  const most = Math.max(0, ...others.map(countOf));
  if (most <= countOf(option)) return null;
  const top = others.filter((o) => countOf(o) === most).map((o) => o.title);
  return `${namesList(top)} ${top.length > 1 ? "hanno" : "ha"} ${votesLabel(most)}, ${option.title} ${countOf(option) || "nessuno"}. Scegliere ${option.title} lo stesso?`;
}

/** «Giulia e Anna l'avevano votata. Ritirarla? Resta tra le scartate.» (§4.3), or null when nobody but its proposer had. */
export function withdrawQuestion(o: MealOption): string | null {
  const supporters = (o.votes?.voters ?? []).filter((v) => !v.proposer);
  if (supporters.length === 0) return null;
  const others = supporters.filter((v) => !v.me).map((v) => authorLabel(v));
  const said = !supporters.some((v) => v.me)
    ? `${namesList(others)} ${others.length > 1 ? "l'avevano" : "l'aveva"} votata.`
    : others.length
      ? `${namesList(["Tu", ...others])} l'avevate votata.`
      : "L'avevi votata anche tu.";
  return `${said} ${o.mine ? "Ritirarla" : "Toglierla"}? Resta tra le scartate.`;
}

// ---------------------------------------------------------------------------
// The wheel (step 4c). An API of before doesn't send `wheel`: then there is none on the page either.
// ---------------------------------------------------------------------------

/** Whether the wheel can turn on this meal, and why not when the page should say it (§6.1, §10). */
export function wheelFor(meal: Meal): "ready" | "limit" | "none" {
  if (meal.kind !== "undecided" || meal.wheel === undefined || meal.vote?.closing || wheelSlices(optionsOf(meal), "all").length === 0) return "none";
  return (meal.wheel?.draws ?? 0) >= CALENDAR_LIMITS.wheelDrawsPerMeal ? "limit" : "ready";
}

/**
 * «Girata da Bianca, tra Gricia e Vellutata»; in one's own calendar there is nobody to name. `brief`,
 * under the wheel whose legend has the names already: «tra 6 opzioni» when they are more than two.
 */
export function drawLine(d: MealWheelDraw, { brief = false }: { brief?: boolean } = {}): string {
  const who = d.automatic ? "Girata alla scadenza" : d.drawnBy ? `Girata da ${authorLabel(d.drawnBy)}` : "Girata";
  return `${who}${d.automatic || d.drawnBy ? "," : ""} tra ${brief && d.entries.length > 2 ? `${d.entries.length} opzioni` : namesList(d.entries.map((e) => e.title))}`;
}

/** «Si decide da solo mercoledì 23 alle 20:00.» (§12.2); null where there is no deadline to speak of. */
export function deadlineLine(meal: Meal): string | null {
  const vote = meal.vote;
  if (!vote?.closeRule) return null;
  if (vote.closing) return "Si sta decidendo…";
  return vote.closesAt ? `Si decide da solo ${dayInSentence(zonedDate(new Date(vote.closesAt)))} alle ${clockTime(vote.closesAt)}.` : "Lo decidete voi: nessuna scadenza.";
}

/** «mer 20:00», for the week (§12.1). */
export function deadlineShort(meal: Meal): string | null {
  const vote = meal.vote;
  if (vote?.closing) return "si sta decidendo";
  return vote?.closesAt ? `${dayShort(zonedDate(new Date(vote.closesAt))).weekday} ${clockTime(vote.closesAt)}` : null;
}

const RULE_LABEL: Record<Exclude<VoteCloseRule, "manual">, string> = { evening_before: "La sera prima", morning_of: "La mattina stessa" };

/** «La sera prima (mercoledì alle 20:00)», «La mattina stessa (giovedì alle 10:00)», «Decidiamo a mano»; the ones already past can't be picked. */
export function deadlineChoices(meal: { date: string; slot: MealSlot }, now: Date): Array<{ value: VoteCloseRule; label: string; disabled: boolean }> {
  const timed = (["evening_before", "morning_of"] as const).flatMap((rule) => {
    if (!closeRuleFits(rule, meal.slot)) return [];
    const at = closingTime(rule, meal.date)!;
    const past = deadlineFor(rule, meal, now) === null;
    return [{ value: rule, label: `${RULE_LABEL[rule]} (${past ? "già passata" : `${weekdayOf(zonedDate(at))} alle ${clockTime(at.toISOString())}`})`, disabled: past }];
  });
  return [...timed, { value: "manual", label: "Decidiamo a mano", disabled: false }];
}

/** After a move whose new deadline was already past (§5.5). */
export const deadlineLost = (before: Meal, after: Meal | undefined): boolean => !!before.vote?.closesAt && after?.kind === "undecided" && after.vote?.closeRule === "manual";
export const DEADLINE_LOST = "La scadenza era già passata: lo decidete voi.";

/**
 * «2 pasti da decidere questa settimana, 1 aspetta il tuo voto» (§9.5), and the meal «Vedi» opens.
 * `ahead`: from today on in any week, from the server; one of before doesn't send it, and then only
 * the meals on screen are counted. In the day view (`daily`) those are open on the page already, so
 * the line is there only for a meal of another day.
 */
export function undecidedNews(meals: readonly Meal[], today: string, ahead: CalendarDays["toDecide"], daily: boolean): { text: string; first: { mealId: string; date: string } } | null {
  const here = meals.filter((m) => m.kind === "undecided" && !m.readOnly && m.date >= today);
  const waiting = here.filter((m) => m.vote?.awaitingMyVote);
  const mine = waiting[0] ?? here[0];
  const { total, awaiting, first } = ahead ?? { total: here.length, awaiting: waiting.length, first: mine ? { mealId: mine.id, date: mine.date } : null };
  if (!first || (daily && here.some((m) => m.id === first.mealId))) return null;
  const where = daily ? "" : total === here.length ? " questa settimana" : here.length > 0 ? "" : total === 1 ? " in un'altra settimana" : " nelle altre settimane";
  const said = `${total === 1 ? "1 pasto" : `${total} pasti`} da decidere${where}`;
  return { first, text: awaiting === 0 ? said : `${said}, ${awaiting === 1 ? "1 aspetta" : `${awaiting} aspettano`} il tuo voto` };
}

/** «Giovedì cena è rimasta da decidere» (§5.6). */
export function leftUndecidedLine(m: { date: string; slot: MealSlot }, more: number): string {
  const day = weekdayOf(m.date);
  const line = `${day.charAt(0).toUpperCase()}${day.slice(1)} ${SLOT_LABEL[m.slot].toLowerCase()} è ${SLOT_FEMININE.has(m.slot) ? "rimasta" : "rimasto"} da decidere`;
  return more === 0 ? line : `${line}, e ${more === 1 ? "un altro pasto" : `altri ${more} pasti`}`;
}

/** «Lunedì: carbonara. L'hai cucinato?» (calendario.md §9.3). */
export function confirmLine(m: { date: string; title: string }): string {
  const day = weekdayOf(m.date);
  return `${day.charAt(0).toUpperCase()}${day.slice(1)}: ${m.title}. L'hai cucinato?`;
}
