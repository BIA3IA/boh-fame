import { CakeSlice, CookingPot, Croissant, type LucideIcon, Salad, Soup, UtensilsCrossed, Wheat, Wine } from "lucide-react";
import styles from "./RecipeArt.module.css";

/**
 * Placeholder for recipes without a usable photo (spec §6.1: neutral
 * illustrations per category, never a generated "photo" of the dish).
 * A flat tile with one line icon per category. Decorative: the title next to it
 * names the recipe.
 */
const ART: Record<string, { icon: LucideIcon; tone: "primary" | "accent" }> = {
  antipasti: { icon: Wheat, tone: "primary" },
  primi: { icon: CookingPot, tone: "accent" },
  secondi: { icon: UtensilsCrossed, tone: "accent" },
  contorni: { icon: Salad, tone: "primary" },
  piatti_unici: { icon: Soup, tone: "accent" },
  dolci: { icon: CakeSlice, tone: "primary" },
  colazioni_merende: { icon: Croissant, tone: "accent" },
  aperitivi_snack: { icon: Wine, tone: "primary" },
};

const ICON_PX = { small: 28, normal: 44, large: 72 } as const;

export function RecipeArt({ categories, className, size = "normal" }: { categories: readonly string[]; className?: string; size?: keyof typeof ICON_PX }) {
  const art = ART[categories[0] ?? ""] ?? { icon: UtensilsCrossed, tone: "primary" as const };
  const Glyph = art.icon;
  return (
    <span className={[styles.art, className].filter(Boolean).join(" ")} data-tone={art.tone} aria-hidden="true">
      <Glyph size={ICON_PX[size]} strokeWidth={size === "small" ? 1.5 : 1.25} focusable="false" aria-hidden="true" />
    </span>
  );
}
