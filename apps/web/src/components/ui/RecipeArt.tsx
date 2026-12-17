import styles from "./RecipeArt.module.css";

/**
 * Placeholder for recipes without a usable photo (spec §6.1: neutral
 * illustrations per category, never a generated "photo" of the dish).
 * Decorative: the title next to it names the recipe.
 */
const ART: Record<string, { icon: string; tone: "primary" | "accent" | "mix" }> = {
  antipasti: { icon: "🫒", tone: "mix" },
  primi: { icon: "🍝", tone: "accent" },
  secondi: { icon: "🍗", tone: "accent" },
  contorni: { icon: "🥗", tone: "primary" },
  piatti_unici: { icon: "🍲", tone: "mix" },
  dolci: { icon: "🍰", tone: "primary" },
  colazioni_merende: { icon: "🥐", tone: "accent" },
  aperitivi_snack: { icon: "🥂", tone: "primary" },
};

export function RecipeArt({ categories, className, size = "normal" }: { categories: readonly string[]; className?: string; size?: "normal" | "small" }) {
  const art = ART[categories[0] ?? ""] ?? { icon: "🍽️", tone: "mix" as const };
  return (
    <span className={[styles.art, size === "small" ? styles.small : "", className].filter(Boolean).join(" ")} data-tone={art.tone} aria-hidden="true">
      <span className={styles.icon}>{art.icon}</span>
    </span>
  );
}
