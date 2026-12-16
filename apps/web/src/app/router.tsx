import { lazy, type ReactNode, Suspense } from "react";
import { createBrowserRouter } from "react-router";
import { Loading } from "../components/ui/Status.tsx";
import { HomePage } from "../features/home/HomePage.tsx";
import { ComingSoon } from "../features/misc/ComingSoon.tsx";
import { NotFoundPage, RouteError } from "../features/misc/NotFoundPage.tsx";
import { Shell } from "./Shell.tsx";

// Shell, home and error pages stay in the main chunk; every other page loads on
// first visit (M6 bundle audit: the single chunk was ~625 kB).
const page = <K extends string>(load: () => Promise<Record<K, () => ReactNode>>, name: K) =>
  lazy(() => load().then((m) => ({ default: m[name] })));
const PrivacyPage = page(() => import("../features/misc/PrivacyPage.tsx"), "PrivacyPage");
const PantriesPage = page(() => import("../features/pantry/PantriesPage.tsx"), "PantriesPage");
const PantryDetailPage = page(() => import("../features/pantry/PantryDetailPage.tsx"), "PantryDetailPage");
const StoreDetailPage = page(() => import("../features/pricing/StoreDetailPage.tsx"), "StoreDetailPage");
const StoresPage = page(() => import("../features/pricing/StoresPage.tsx"), "StoresPage");
const CatalogPage = page(() => import("../features/recipes/CatalogPage.tsx"), "CatalogPage");
const DraftReviewPage = page(() => import("../features/recipes/DraftReviewPage.tsx"), "DraftReviewPage");
const FavoritesPage = page(() => import("../features/recipes/FavoritesPage.tsx"), "FavoritesPage");
const ImportPage = page(() => import("../features/recipes/ImportPage.tsx"), "ImportPage");
const RecipeDetailPage = page(() => import("../features/recipes/RecipeDetailPage.tsx"), "RecipeDetailPage");
const NewRecipePage = page(() => import("../features/recipes/RecipeFormPage.tsx"), "NewRecipePage");
const EditRecipePage = page(() => import("../features/recipes/RecipeFormPage.tsx"), "EditRecipePage");
const SettingsPage = page(() => import("../features/settings/SettingsPage.tsx"), "SettingsPage");
const SourcesPage = page(() => import("../features/sources/SourcesPage.tsx"), "SourcesPage");

const lazyPage = (element: ReactNode) => <Suspense fallback={<Loading />}>{element}</Suspense>;

/** Routes from spec §4.4. Later milestones replace the ComingSoon elements. */
export const routes = [
  {
    path: "/",
    element: <Shell />,
    errorElement: <RouteError />,
    children: [
      { index: true, element: <HomePage /> },
      { path: "ricette", element: lazyPage(<CatalogPage />) },
      { path: "ricette/nuova", element: lazyPage(<NewRecipePage />) },
      { path: "ricette/:recipeId/modifica", element: lazyPage(<EditRecipePage />) },
      { path: "ricette/:recipeId/versioni/:versionId", element: lazyPage(<RecipeDetailPage />) },
      { path: "ricette/:recipeId/:slug?", element: lazyPage(<RecipeDetailPage />) },
      {
        path: "scegli",
        element: <ComingSoon title="Tre proposte" lead="Boh, scegli tu." milestone="M4" what="Le tre proposte con rimescolamento." />,
      },
      { path: "dispense", element: lazyPage(<PantriesPage />) },
      { path: "dispense/:pantryId", element: lazyPage(<PantryDetailPage />) },
      { path: "negozi", element: lazyPage(<StoresPage />) },
      { path: "negozi/:contextId", element: lazyPage(<StoreDetailPage />) },
      { path: "importa", element: lazyPage(<ImportPage />) },
      { path: "importazioni/:draftId", element: lazyPage(<DraftReviewPage />) },
      {
        path: "liste",
        element: <ComingSoon title="Liste della spesa" lead="Quello che manca, in confezioni vere." milestone="M4" what="Le liste della spesa." />,
      },
      {
        path: "liste/:listId",
        element: <ComingSoon title="Lista della spesa" lead="" milestone="M4" what="Il dettaglio delle liste." />,
      },
      {
        path: "gruppi",
        element: <ComingSoon title="Decidiamo insieme" lead="Una stanza, un link, i voti di tutti." milestone="M5" what="Le stanze di gruppo." />,
      },
      { path: "gruppi/:roomId", element: <ComingSoon title="Stanza" lead="" milestone="M5" what="Le stanze di gruppo." /> },
      { path: "invito/:roomId", element: <ComingSoon title="Invito" lead="" milestone="M5" what="Gli inviti alle stanze." /> },
      { path: "preferiti", element: lazyPage(<FavoritesPage />) },
      {
        path: "storico",
        element: <ComingSoon title="Storico" lead="Cosa hai cucinato." milestone="M4" what="Lo storico dei piatti cucinati." />,
      },
      { path: "cucina/:recipeId", element: <ComingSoon title="Modalità cucina" lead="" milestone="M4" what="Passaggi e timer." /> },
      { path: "impostazioni", element: lazyPage(<SettingsPage />) },
      { path: "fonti", element: lazyPage(<SourcesPage />) },
      { path: "privacy", element: lazyPage(<PrivacyPage />) },
      { path: "*", element: <NotFoundPage /> },
    ],
  },
];

export const createRouter = () => createBrowserRouter(routes);
