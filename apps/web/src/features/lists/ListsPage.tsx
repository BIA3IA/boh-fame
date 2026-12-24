import type { ListRecipeRef } from "@boh/contracts";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { ButtonLink } from "../../components/ui/Button.tsx";
import { ConnectionBanner } from "../../components/ui/Controls.tsx";
import { PageHeader } from "../../components/ui/Page.tsx";
import { RecipeArt } from "../../components/ui/RecipeArt.tsx";
import { Empty, ErrorState, Loading } from "../../components/ui/Status.tsx";
import { listsQuery } from "../../lib/queries.ts";
import { DOT } from "../../lib/text.ts";
import { recipesLabel, spanLabel } from "./text.ts";
import styles from "./lists.module.css";
import { AccountOnly, GATES } from "../account/AccountGate.tsx";
import { houseLabel, houseListsQuery, useScope } from "../houses/data.ts";
import { ScopePicker } from "../houses/ScopePicker.tsx";

const dateLabel = (iso: string) => new Date(iso).toLocaleDateString("it-IT", { day: "numeric", month: "short", timeZone: "Europe/Rome" });

const PICTURES = 4;

/** What is cooked with it, for the eye: a few pictures and how many more. How many recipes there are is in words above. */
function RecipePictures({ recipes }: { recipes: ListRecipeRef[] }) {
  if (recipes.length === 0) return null;
  const shown = recipes.slice(0, PICTURES);
  return (
    <div className={styles.pictures} aria-hidden="true">
      {shown.map((r) => (
        <Picture key={r.id} recipe={r} />
      ))}
      {recipes.length > shown.length ? <span className={styles.picturesMore}>+{recipes.length - shown.length}</span> : null}
    </div>
  );
}

function Picture({ recipe }: { recipe: ListRecipeRef }) {
  const [failed, setFailed] = useState(false);
  if (!recipe.imageUrl || failed) return <RecipeArt categories={recipe.categories} size="small" still seed={recipe.id} className={styles.picture} />;
  return <img src={recipe.imageUrl} alt="" loading="lazy" referrerPolicy="no-referrer" className={styles.picture} onError={() => setFailed(true)} />;
}

function ListsPageContent() {
  const { scope, houses, setScope, ready } = useScope();
  const house = scope.kind === "house" ? scope.house : null;
  const mine = useQuery({ ...listsQuery, enabled: ready && !house });
  const ofHouse = useQuery({ ...houseListsQuery(house?.id ?? ""), enabled: house !== null });
  const lists = house ? ofHouse : mine;
  return (
    <>
      <PageHeader title="Boh, lista della spesa" lead="Quello che manca, in confezioni vere, raggruppato per reparto." />
      <ScopePicker scope={scope} houses={houses} onChange={setScope} label="Di chi sono le liste" mine="Le mie" />
      <ConnectionBanner />
      {/* The one main action of the page (§3.6): the rest is the lists themselves. */}
      <div className={styles.mainAction}>
        <ButtonLink to={house ? `/liste/nuova?casa=${house.id}` : "/liste/nuova"} variant="accent" size="large" className="fill-narrow">
          Fai una lista
        </ButtonLink>
      </div>
      {!ready || lists.isPending ? (
        <Loading />
      ) : lists.isError ? (
        <ErrorState error={lists.error} onRetry={() => void lists.refetch()} />
      ) : lists.data.length === 0 && house ? (
        <Empty title={`${houseLabel(house.name)} non ha ancora liste`} art="list">
          <p>
            «Fai una lista» mette insieme quello che manca: chi è in casa la vede, la spunta e la cambia. Anche da una ricetta: premi «In lista» e scegli «{houseLabel(house.name)}».
          </p>
        </Empty>
      ) : lists.data.length === 0 ? (
        <Empty title="Nessuna lista per ora" art="list">
          <p>«Fai una lista» mette insieme quello che manca dal calendario e dalla dispensa, o quello che scrivi tu. Anche da una ricetta: premi «In lista».</p>
          <div className={styles.emptyActions}>
            <ButtonLink to="/scegli" variant="secondary">
              Trova una ricetta
            </ButtonLink>
          </div>
        </Empty>
      ) : (
        <ul className={styles.summaries}>
          {lists.data.map((l) => {
            const done = l.itemCount > 0 && l.checkedCount === l.itemCount;
            const pct = l.itemCount ? Math.round((l.checkedCount / l.itemCount) * 100) : 0;
            return (
              <li key={l.id} className={styles.summary}>
                <Link to={`/liste/${l.id}`} className={styles.summaryLink}>
                  {l.name}
                </Link>
                <p className={styles.summaryMeta}>
                  {[
                    l.recipeTitles.length > 0 ? recipesLabel(l.recipeTitles.length) : "Solo righe a mano",
                    l.days ? spanLabel(l.days) : `aggiornata il ${dateLabel(l.updatedAt)}`,
                    l.status === "archived" ? "archiviata" : null,
                  ]
                    .filter(Boolean)
                    .join(DOT)}
                </p>
                <RecipePictures recipes={l.recipes} />
                <div className={styles.progressRow}>
                  <span className={styles.progress} aria-hidden="true">
                    <span style={{ transform: `scaleX(${pct / 100})` }} />
                  </span>
                  <span className={styles.progressText}>
                    {done ? "Tutto preso" : `${l.checkedCount} di ${l.itemCount} presi`}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

/** Needs an account (docs/decisions.md, «Cosa serve l'account»); guests see the sign-in panel. */
export function ListsPage() {
  return (
    <AccountOnly title="Boh, lista della spesa" gate={GATES.lists}>
      <ListsPageContent />
    </AccountOnly>
  );
}
