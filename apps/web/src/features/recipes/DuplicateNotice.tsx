import type { DuplicateRecipeDetails } from "@boh/contracts";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { ApiError } from "../../lib/api.ts";
import f from "../forms.module.css";

/** The public recipe a 409 DUPLICATE_RECIPE points to, or null for any other error. */
export function duplicateOf(error: unknown): DuplicateRecipeDetails | null {
  if (!(error instanceof ApiError) || error.code !== "DUPLICATE_RECIPE") return null;
  const { recipeId, title } = error.details as Partial<DuplicateRecipeDetails>;
  return typeof recipeId === "string" ? { recipeId, title: typeof title === "string" ? title : "" } : null;
}

/**
 * «C'è già: apri la ricetta» (docs/decisions.md, 18/12/2026): the same recipe is already
 * public, imported by someone else or written with the same title.
 */
export function DuplicateNotice({ duplicate, children }: { duplicate: DuplicateRecipeDetails; children?: ReactNode }) {
  return (
    <p className={f.error} role="alert">
      C'è già: <Link to={`/ricette/${duplicate.recipeId}`}>apri la ricetta</Link>
      {duplicate.title ? <> «{duplicate.title}»</> : null}.{children ? <> {children}</> : null}
    </p>
  );
}
