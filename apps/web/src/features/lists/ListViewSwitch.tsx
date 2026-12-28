import { Segmented } from "../../components/ui/Segmented.tsx";
import { usePreference } from "../../lib/preferences.ts";
import type { ListView } from "./text.ts";

/** How this device looks at the lists: by aisle, to walk the shop, or by recipe, to see what each one takes. */
export function useListView(manyRecipes: boolean): [ListView, (v: ListView) => void] {
  const [saved, save] = usePreference("listView");
  // With one recipe they would be the same list.
  return [manyRecipes && saved === "recipe" ? "recipe" : "aisle", (v) => save(v === "recipe" ? v : null)];
}

export function ListViewSwitch({ view, onChange }: { view: ListView; onChange: (v: ListView) => void }) {
  return (
    <Segmented
      fill
      label="Come vedere la lista"
      value={view}
      onChange={onChange}
      options={[
        { value: "aisle", label: "Per reparto" },
        { value: "recipe", label: "Per ricetta" },
      ]}
    />
  );
}
