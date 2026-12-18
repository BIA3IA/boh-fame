import { ImportSelectionKey } from "@boh/contracts";
import { z } from "zod";
import gzCasa from "../../seed-data/import-selections/giallozafferano-casa.json" with { type: "json" };
import gzCasa2 from "../../seed-data/import-selections/giallozafferano-casa-2.json" with { type: "json" };
import gzClassici from "../../seed-data/import-selections/giallozafferano-classici.json" with { type: "json" };

/**
 * Curated import selections (owner's request, docs/sources.md). Only titles and
 * addresses live in the repository: the content is fetched on the user's request
 * and stays private. Bundled as JSON so the built API does not need seed-data/.
 */
export const ImportSelectionFile = z.object({
  key: ImportSelectionKey,
  title: z.string().min(1),
  description: z.string().min(1),
  sourceKey: z.string().min(1),
  chosenBy: z.string(),
  verification: z.string(),
  recipes: z
    .array(z.object({ title: z.string().min(1), category: z.string(), url: z.url({ protocol: /^https$/ }) }))
    .min(1)
    .refine((r) => new Set(r.map((x) => x.url)).size === r.length, "URL duplicati"),
});
export type ImportSelectionFile = z.infer<typeof ImportSelectionFile>;

export const IMPORT_SELECTIONS: readonly ImportSelectionFile[] = [ImportSelectionFile.parse(gzCasa), ImportSelectionFile.parse(gzCasa2), ImportSelectionFile.parse(gzClassici)];

export function getImportSelection(key: string): ImportSelectionFile | undefined {
  return IMPORT_SELECTIONS.find((s) => s.key === key);
}
