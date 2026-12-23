import type { RecipeDetail } from "@boh/contracts";
import { type ReactNode, useState } from "react";
import { RecipeArt } from "../../components/ui/RecipeArt.tsx";
import styles from "./recipeTop.module.css";

/**
 * The top of a recipe, on its page and in a room: the picture on one side, everything that says
 * what the recipe is beside it, one column on a phone (docs/design.md, «Impaginazione»). The
 * picture has its size before it loads, so nothing moves when it arrives.
 */
export function RecipeTop({ r, children }: { r: RecipeDetail; children: ReactNode }) {
  const linked = r.capabilities.canShowImage ? r.imageUrl : null;
  // By address: another recipe's photo gets its own try.
  const [failed, setFailed] = useState<string | null>(null);
  const photo = linked === failed ? null : linked;
  return (
    <div className={styles.top} data-picture={photo ? "photo" : "art"}>
      <div className={styles.picture}>
        {photo ? (
          // Linked from the source, never copied (spec §8.3): no referrer leaks to it.
          <img src={photo} alt={r.imageAlt ?? ""} referrerPolicy="no-referrer" onError={() => setFailed(photo)} />
        ) : (
          <RecipeArt categories={r.categories} className={styles.art} size="large" seed={r.id} />
        )}
      </div>
      <div className={styles.text}>{children}</div>
    </div>
  );
}
