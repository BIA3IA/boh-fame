/** How many sixths of the row a group takes on a wide screen, and how many columns of foods fit in it. */
const COLUMNS = { 2: 1, 3: 1, 4: 2, 6: 3 } as const;
export type Span = keyof typeof COLUMNS;

const ROWS: readonly (readonly Span[])[] = [[2, 2, 2], [3, 3], [2, 4], [4, 2], [6]];

/** The title and the edges of a card, in rows of food. */
const FRAME = 1.5;

/**
 * The groups of the pantry side by side on a wide screen, in the order they come: of all the ways
 * to fill the rows edge to edge, the one that ends up shortest and with the least empty room in
 * its cards. A long group gets a wide card, three short ones share a row.
 */
export function arrange(counts: readonly number[]): Span[] {
  const from = (at: number): { cost: number; spans: Span[] } => {
    if (at === counts.length) return { cost: 0, spans: [] };
    let best = { cost: Infinity, spans: [] as Span[] };
    for (const row of ROWS) {
      if (at + row.length > counts.length) continue;
      const rest = from(at + row.length);
      const height = Math.max(...row.map((span, i) => Math.ceil(counts[at + i]! / COLUMNS[span])));
      // Room for a food with none in it, as a part of a row as wide as the page.
      const empty = row.reduce((sum, span, i) => sum + ((height * COLUMNS[span] - counts[at + i]!) * span) / (6 * COLUMNS[span]), 0);
      const cost = FRAME + height + empty + rest.cost;
      if (cost < best.cost) best = { cost, spans: [...row, ...rest.spans] };
    }
    return best;
  };
  return from(0).spans;
}
