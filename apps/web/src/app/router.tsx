import { createBrowserRouter } from "react-router";
import { CookPage } from "../features/cook/CookPage.tsx";
import { DecidePage } from "../features/decide/DecidePage.tsx";
import { HistoryPage } from "../features/history/HistoryPage.tsx";
import { HomePage } from "../features/home/HomePage.tsx";
import { ListDetailPage } from "../features/lists/ListDetailPage.tsx";
import { ListsPage } from "../features/lists/ListsPage.tsx";
import { NotFoundPage, RouteError } from "../features/misc/NotFoundPage.tsx";
import { PrivacyPage } from "../features/misc/PrivacyPage.tsx";
import { PantriesPage } from "../features/pantry/PantriesPage.tsx";
import { PantryDetailPage } from "../features/pantry/PantryDetailPage.tsx";
import { StoreDetailPage } from "../features/pricing/StoreDetailPage.tsx";
import { StoresPage } from "../features/pricing/StoresPage.tsx";
import { CatalogPage } from "../features/recipes/CatalogPage.tsx";
import { DraftReviewPage } from "../features/recipes/DraftReviewPage.tsx";
import { FavoritesPage } from "../features/recipes/FavoritesPage.tsx";
import { ImportPage } from "../features/recipes/ImportPage.tsx";
import { RecipeDetailPage } from "../features/recipes/RecipeDetailPage.tsx";
import { EditRecipePage, NewRecipePage } from "../features/recipes/RecipeFormPage.tsx";
import { GroupsPage } from "../features/rooms/GroupsPage.tsx";
import { JoinPage } from "../features/rooms/JoinPage.tsx";
import { RoomListPage } from "../features/rooms/RoomListPage.tsx";
import { RoomPage } from "../features/rooms/RoomPage.tsx";
import { RoomRecipePage } from "../features/rooms/RoomRecipePage.tsx";
import { SettingsPage } from "../features/settings/SettingsPage.tsx";
import { SourcesPage } from "../features/sources/SourcesPage.tsx";
import { Shell } from "./Shell.tsx";

/** Routes from spec §4.4. */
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
      { path: "scegli", element: <DecidePage /> },
      { path: "dispense", element: <PantriesPage /> },
      { path: "dispense/:pantryId", element: <PantryDetailPage /> },
      { path: "negozi", element: <StoresPage /> },
      { path: "negozi/:contextId", element: <StoreDetailPage /> },
      { path: "importa", element: <ImportPage /> },
      { path: "importazioni/:draftId", element: <DraftReviewPage /> },
      { path: "liste", element: <ListsPage /> },
      { path: "liste/:listId", element: <ListDetailPage /> },
      { path: "gruppi", element: <GroupsPage /> },
      { path: "gruppi/:roomId", element: <RoomPage /> },
      { path: "gruppi/:roomId/lista", element: <RoomListPage /> },
      { path: "gruppi/:roomId/ricette/:versionId", element: <RoomRecipePage /> },
      // The token travels in the fragment (#…): the room id is never needed in the link.
      { path: "invito", element: <JoinPage /> },
      { path: "invito/:roomId", element: <JoinPage /> },
      { path: "preferiti", element: <FavoritesPage /> },
      { path: "storico", element: <HistoryPage /> },
      { path: "cucina/:recipeId", element: <CookPage /> },
      { path: "impostazioni", element: <SettingsPage /> },
      { path: "fonti", element: <SourcesPage /> },
      { path: "privacy", element: <PrivacyPage /> },
      { path: "*", element: <NotFoundPage /> },
    ],
  },
];

export const createRouter = () => createBrowserRouter(routes);
