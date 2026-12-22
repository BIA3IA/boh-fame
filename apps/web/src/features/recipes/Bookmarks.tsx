import type { ImportItem, RecipeBookmark } from "@boh/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { RecipeArt } from "../../components/ui/RecipeArt.tsx";
import { ErrorState } from "../../components/ui/Status.tsx";
import { api } from "../../lib/api.ts";
import { bookmarksQuery, queryKeys } from "../../lib/queries.ts";
import f from "../forms.module.css";
import styles from "./bookmarks.module.css";

/**
 * Bookmarks (docs/algoritmi/import.md §3.3): a link with its title and image, saved from an
 * import's row when the page has no recipe we can read, or the site is not one we read. They live in
 * «Da completare» among one's recipes until «Scrivila tu» turns them into a recipe.
 */

/** «Scrivila tu» with title and link already there. */
export const writeFromBookmark = (id: string) => `/ricette/nuova?segnalibro=${id}`;

/** «Scrivila tu» from a report row: the title we found, if any (the link comes with a bookmark). */
export const writeFromTitle = (title: string | null) => (title ? `/ricette/nuova?titolo=${encodeURIComponent(title)}` : "/ricette/nuova");

/**
 * The actions of a report row that offers a bookmark: «Salva il link» opens a title field
 * (the title found on the page, or empty for a site we do not read), «Scrivila tu» the form.
 * Once saved, the row's status says «Tra i segnalibri» and «Scrivila tu» brings the link along.
 * On a phone the three buttons share one row in equal parts (two rows under 360 px), under the field when it is open.
 * `discard`: «Non la voglio» or «Toglila», the way to answer no.
 */
export function BookmarkActions({ item, title, onSaved, discard }: { item: ImportItem; title: string; onSaved: (b: RecipeBookmark) => void; discard?: ReactNode }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(item.title ?? "");
  const ids = { input: useId(), error: useId() };
  const save = useMutation({
    mutationFn: () => api<RecipeBookmark>("/recipe-bookmarks", { method: "POST", body: { importItemId: item.id, title: text.trim() } }),
    onSuccess: (b) => {
      setOpen(false);
      void qc.invalidateQueries({ queryKey: queryKeys.bookmarks });
      onSaved(b);
    },
  });
  if (item.bookmarkId) {
    return (
      <div className={styles.rowActions}>
        <ButtonLink to={writeFromBookmark(item.bookmarkId)} variant="secondary" aria-label={`Scrivila tu: ${title}`}>
          Scrivila tu
        </ButtonLink>
      </div>
    );
  }
  if (open) {
    const onSubmit = (e: FormEvent) => {
      e.preventDefault();
      if (text.trim() && !save.isPending) save.mutate();
    };
    return (
      <form className={styles.titleForm} onSubmit={onSubmit} noValidate>
        <label htmlFor={ids.input} className={f.label}>
          Titolo del segnalibro
        </label>
        <div className={styles.titleRow}>
          <input
            id={ids.input}
            className={f.input}
            value={text}
            maxLength={160}
            autoComplete="off"
            aria-invalid={save.isError}
            aria-describedby={save.isError ? ids.error : undefined}
            onChange={(e) => setText(e.target.value)}
            // The field appears on the user's own click: taking the focus there is expected.
            autoFocus
          />
          <Button type="submit" variant="secondary" disabled={!text.trim() || save.isPending}>
            {save.isPending ? "Salvo…" : "Salva"}
          </Button>
          <Button variant="secondary" onClick={() => setOpen(false)}>
            Annulla
          </Button>
        </div>
        {save.isError ? (
          <p id={ids.error} className={f.error} role="alert">
            {(save.error as Error).message}
          </p>
        ) : null}
      </form>
    );
  }
  return (
    <div className={styles.rowActions}>
      <Button variant="secondary" onClick={() => setOpen(true)} aria-label={`Salva il link tra i segnalibri: ${title}`}>
        Salva il link
      </Button>
      <ButtonLink to={writeFromTitle(item.title)} variant="secondary" aria-label={`Scrivila tu: ${title}`}>
        Scrivila tu
      </ButtonLink>
      {discard}
    </div>
  );
}

/**
 * The source's own image, linked and never copied (AGENTS.md); decorative next to the title.
 * Without one, or when the source stops serving it, the flat tile of recipes without a photo
 * (docs/design.md 13), never a broken image.
 */
export function BookmarkThumb({ bookmark }: { bookmark: RecipeBookmark }) {
  const [failed, setFailed] = useState(false);
  if (!bookmark.imageUrl || failed) return <RecipeArt categories={[]} size="small" className={styles.thumb} seed={bookmark.id} />;
  return <img className={styles.thumb} src={bookmark.imageUrl} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />;
}

function BookmarkRow({ bookmark }: { bookmark: RecipeBookmark }) {
  const qc = useQueryClient();
  const remove = useMutation({
    mutationFn: () => api<void>(`/recipe-bookmarks/${bookmark.id}`, { method: "DELETE" }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: queryKeys.bookmarks }),
  });
  return (
    <li className={styles.row}>
      <BookmarkThumb bookmark={bookmark} />
      <div className={styles.body}>
        <p className={styles.title}>{bookmark.title}</p>
        <p className={styles.meta}>
          <a href={bookmark.url} target="_blank" rel="noopener noreferrer">
            {bookmark.siteName}
          </a>
        </p>
        {remove.isError ? (
          <p className={f.error} role="alert">
            {(remove.error as Error).message}
          </p>
        ) : null}
      </div>
      <div className={styles.rowActions}>
        <ButtonLink to={writeFromBookmark(bookmark.id)} variant="secondary" aria-label={`Scrivila tu: ${bookmark.title}`}>
          Scrivila tu
        </ButtonLink>
        <Button variant="secondary" disabled={remove.isPending} onClick={() => remove.mutate()} aria-label={`Togli il segnalibro: ${bookmark.title}`}>
          Togli
        </Button>
      </div>
    </li>
  );
}

/** «Da completare»: shown among one's own recipes, only when there is something to complete. */
export function BookmarkSection() {
  const bookmarks = useQuery(bookmarksQuery);
  if (bookmarks.isError) return <ErrorState error={bookmarks.error} onRetry={() => void bookmarks.refetch()} />;
  if (!bookmarks.data || bookmarks.data.items.length === 0) return null;
  return (
    <section className={styles.section} aria-labelledby="bookmarks-title">
      <h2 id="bookmarks-title" className={styles.heading}>
        Da completare
      </h2>
      <p className={f.hint}>Link salvati con titolo e foto, senza ingredienti: scrivi tu la ricetta quando vuoi, il link resta citato.</p>
      <ul className={styles.list}>
        {bookmarks.data.items.map((b) => (
          <BookmarkRow key={b.id} bookmark={b} />
        ))}
      </ul>
    </section>
  );
}
