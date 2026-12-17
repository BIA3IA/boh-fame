import { DIFFICULTY_LABELS, type RoomRecipeCard } from "@boh/contracts";
import type { ReactNode } from "react";
import { formatMinutes } from "../recipes/format.ts";
import styles from "./rooms.module.css";

/** Public recipes have their own page; private ones are readable only inside the room. */
export function recipeHref(roomId: string, card: Pick<RoomRecipeCard, "recipeId" | "recipeVersionId" | "isPublic">): string | null {
  if (card.isPublic && card.recipeId) return `/ricette/${card.recipeId}`;
  if (card.recipeVersionId) return `/gruppi/${roomId}/ricette/${card.recipeVersionId}`;
  return null;
}

export function recipeMeta(card: Pick<RoomRecipeCard, "totalMinutes" | "difficulty">): string {
  return [card.totalMinutes !== null ? formatMinutes(card.totalMinutes) : "tempo da verificare", DIFFICULTY_LABELS[card.difficulty]].join(" · ");
}

/** Photo when the source allows it, otherwise a warm placeholder with the initial. */
export function Thumb({ card, size = "m" }: { card: Pick<RoomRecipeCard, "imageUrl" | "imageAlt" | "title">; size?: "s" | "m" | "l" }) {
  return (
    <span className={styles.thumb} data-size={size} aria-hidden={card.imageUrl ? undefined : true}>
      {card.imageUrl ? <img src={card.imageUrl} alt={card.imageAlt ?? ""} loading="lazy" /> : <span className={styles.thumbInitial}>{card.title.trim().charAt(0).toUpperCase()}</span>}
    </span>
  );
}

export function RecipeTile({ card, children, footer }: { card: RoomRecipeCard; children?: ReactNode; footer?: ReactNode }) {
  return (
    <div className={styles.tile}>
      <Thumb card={card} />
      <div className={styles.tileBody}>
        <h3 className={styles.tileTitle}>{card.title}</h3>
        <p className={styles.tileMeta}>{recipeMeta(card)}</p>
        {children}
      </div>
      {footer ? <div className={styles.tileFooter}>{footer}</div> : null}
    </div>
  );
}
