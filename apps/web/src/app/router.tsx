import { createBrowserRouter } from "react-router";
import { HomePage } from "../features/home/HomePage.tsx";
import { ComingSoon } from "../features/misc/ComingSoon.tsx";
import { NotFoundPage, RouteError } from "../features/misc/NotFoundPage.tsx";
import { PrivacyPage } from "../features/misc/PrivacyPage.tsx";
import { PantriesPage } from "../features/pantry/PantriesPage.tsx";
import { PantryDetailPage } from "../features/pantry/PantryDetailPage.tsx";
import { StoreDetailPage } from "../features/pricing/StoreDetailPage.tsx";
import { StoresPage } from "../features/pricing/StoresPage.tsx";
import { CatalogPage } from "../features/recipes/CatalogPage.tsx";
import { FavoritesPage } from "../features/recipes/FavoritesPage.tsx";
import { ImportPage } from "../features/recipes/ImportPage.tsx";
import { RecipeDetailPage } from "../features/recipes/RecipeDetailPage.tsx";
import { EditRecipePage, NewRecipePage } from "../features/recipes/RecipeFormPage.tsx";
import { SettingsPage } from "../features/settings/SettingsPage.tsx";
import { SourcesPage } from "../features/sources/SourcesPage.tsx";
import { Shell } from "./Shell.tsx";

/** Routes from spec §4.4. Later milestones replace the ComingSoon elements. */
export const routes = [
  {
    path: "/",
    element: <Shell />,
    errorElement: <RouteError />,
    children: [
      { index: true, element: <HomePage /> },
      { path: "ricette", element: <CatalogPage /> },
      { path: "ricette/nuova", element: <NewRecipePage /> },
      { path: "ricette/:recipeId/modifica", element: <EditRecipePage /> },
      { path: "ricette/:recipeId/versioni/:versionId", element: <RecipeDetailPage /> },
      { path: "ricette/:recipeId/:slug?", element: <RecipeDetailPage /> },
      {
        path: "scegli",
        element: <ComingSoon title="Tre proposte" lead="Boh, scegli tu." milestone="M4" what="Le tre proposte con rimescolamento." />,
      },
      { path: "dispense", element: <PantriesPage /> },
      { path: "dispense/:pantryId", element: <PantryDetailPage /> },
      { path: "negozi", element: <StoresPage /> },
      { path: "negozi/:contextId", element: <StoreDetailPage /> },
      { path: "importa", element: <ImportPage /> },
      {
        path: "importazioni/:jobId",
        element: <ComingSoon title="Importazione" lead="Stato e revisione." milestone="M2" what="La revisione delle importazioni." />,
      },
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
      { path: "preferiti", element: <FavoritesPage /> },
      {
        path: "storico",
        element: <ComingSoon title="Storico" lead="Cosa hai cucinato." milestone="M4" what="Lo storico dei piatti cucinati." />,
      },
      { path: "cucina/:recipeId", element: <ComingSoon title="Modalità cucina" lead="" milestone="M4" what="Passaggi e timer." /> },
      { path: "impostazioni", element: <SettingsPage /> },
      { path: "fonti", element: <SourcesPage /> },
      { path: "privacy", element: <PrivacyPage /> },
      { path: "*", element: <NotFoundPage /> },
    ],
  },
];

export const createRouter = () => createBrowserRouter(routes);
