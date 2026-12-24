const plain = (name: string) => name.trim().toLocaleLowerCase("it");

/**
 * The author to write beside the source, or null when there is none or it is the source itself: many
 * sites sign a recipe with their own name, and «GialloZafferano · GialloZafferano» says it twice.
 */
export function authorBeside(sourceName: string, author: string | null | undefined): string | null {
  const name = author?.trim();
  return name && plain(name) !== plain(sourceName) ? name : null;
}
