import type { LucideIcon } from "lucide-react";

/**
 * One icon family for the whole app (Lucide, 24 px grid, one stroke weight), so icons
 * never mix with emoji or ad-hoc drawings (docs/design.md). Always decorative: the
 * text next to an icon carries the meaning.
 */
export function Icon({ as: Glyph, size = 20, className, filled = false }: { as: LucideIcon; size?: number; className?: string; filled?: boolean }) {
  // `filled`: a shape that shows a state by filling in (the favourite heart), same outline.
  return <Glyph size={size} strokeWidth={1.75} absoluteStrokeWidth className={className} fill={filled ? "currentColor" : "none"} aria-hidden="true" focusable="false" />;
}
