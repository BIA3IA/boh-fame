import { lazy, type ReactNode, Suspense } from "react";
import { createBrowserRouter } from "react-router";
import { Loading } from "../components/ui/Status.tsx";
import { HomePage } from "../features/home/HomePage.tsx";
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
const DecidePage = page(() => import("../features/decide/DecidePage.tsx"), "DecidePage");
const ListsPage = page(() => import("../features/lists/ListsPage.tsx"), "ListsPage");
const GuidedListPage = page(() => import("../features/lists/GuidedListPage.tsx"), "GuidedListPage");
const ListDetailPage = page(() => import("../features/lists/ListDetailPage.tsx"), "ListDetailPage");
const CookPage = page(() => import("../features/cook/CookPage.tsx"), "CookPage");
const HistoryPage = page(() => import("../features/history/HistoryPage.tsx"), "HistoryPage");
const PersonalWheelPage = page(() => import("../features/wheel/PersonalWheelPage.tsx"), "PersonalWheelPage");
const GroupsPage = page(() => import("../features/rooms/GroupsPage.tsx"), "GroupsPage");
const RoomPage = page(() => import("../features/rooms/RoomPage.tsx"), "RoomPage");
const RoomListPage = page(() => import("../features/rooms/RoomListPage.tsx"), "RoomListPage");
const RoomRecipePage = page(() => import("../features/rooms/RoomRecipePage.tsx"), "RoomRecipePage");
const HousesPage = page(() => import("../features/houses/HousesPage.tsx"), "HousesPage");
const HousePage = page(() => import("../features/houses/HousePage.tsx"), "HousePage");
const HouseJoinPage = page(() => import("../features/houses/HouseJoinPage.tsx"), "HouseJoinPage");
const CalendarPage = page(() => import("../features/calendar/CalendarPage.tsx"), "CalendarPage");
const JoinPage = page(() => import("../features/rooms/JoinPage.tsx"), "JoinPage");
const OperatorCatalogPage = page(() => import("../features/operator/OperatorCatalogPage.tsx"), "OperatorCatalogPage");
const OwnFoodsPage = page(() => import("../features/foods/OwnFoodsPage.tsx"), "OwnFoodsPage");

const lazyPage = (element: ReactNode) => <Suspense fallback={<Loading />}>{element}</Suspense>;

/** Routes from spec §4.4. */
export const routes = [
  {
    path: "/",
    element: <Shell />,
    // Errors outside a page (the shell itself): no top bar, so the page brings its own margins.
    errorElement: <RouteError bare />,
    children: [
      {
        // Errors in a page keep the top bar, the margins and the footer around them.
        errorElement: <RouteError />,
        children: [
          { index: true, element: <HomePage /> },
          { path: "ricette", element: lazyPage(<CatalogPage />) },
          { path: "ricette/nuova", element: lazyPage(<NewRecipePage />) },
          { path: "ricette/:recipeId/modifica", element: lazyPage(<EditRecipePage />) },
          { path: "ricette/:recipeId/versioni/:versionId", element: lazyPage(<RecipeDetailPage />) },
          { path: "ricette/:recipeId/:slug?", element: lazyPage(<RecipeDetailPage />) },
          { path: "scegli", element: lazyPage(<DecidePage />) },
          { path: "ruota", element: lazyPage(<PersonalWheelPage />) },
          { path: "dispense", element: lazyPage(<PantriesPage />) },
          { path: "dispense/:pantryId", element: lazyPage(<PantryDetailPage />) },
          { path: "alimenti", element: lazyPage(<OwnFoodsPage />) },
          { path: "negozi", element: lazyPage(<StoresPage />) },
          { path: "negozi/:contextId", element: lazyPage(<StoreDetailPage />) },
          { path: "importa", element: lazyPage(<ImportPage />) },
          { path: "importazioni/:draftId", element: lazyPage(<DraftReviewPage />) },
          { path: "liste", element: lazyPage(<ListsPage />) },
          { path: "liste/nuova", element: lazyPage(<GuidedListPage />) },
          { path: "liste/:listId", element: lazyPage(<ListDetailPage />) },
          { path: "gruppi", element: lazyPage(<GroupsPage />) },
          { path: "gruppi/:roomId", element: lazyPage(<RoomPage />) },
          { path: "gruppi/:roomId/lista", element: lazyPage(<RoomListPage />) },
          { path: "gruppi/:roomId/ricette/:versionId", element: lazyPage(<RoomRecipePage />) },
          // The token travels in the fragment (#…): the room id is never needed in the link.
          { path: "invito", element: lazyPage(<JoinPage />) },
          { path: "invito/:roomId", element: lazyPage(<JoinPage />) },
          { path: "casa", element: lazyPage(<HousesPage />) },
          // Like the rooms' invite, the token travels in the fragment (docs/algoritmi/condivisione.md §5.1).
          { path: "casa/invito", element: lazyPage(<HouseJoinPage />) },
          { path: "casa/:houseId", element: lazyPage(<HousePage />) },
          { path: "calendario", element: lazyPage(<CalendarPage />) },
          { path: "preferiti", element: lazyPage(<FavoritesPage />) },
          { path: "storico", element: lazyPage(<HistoryPage />) },
          { path: "cucina/:recipeId", element: lazyPage(<CookPage />) },
          { path: "impostazioni", element: lazyPage(<SettingsPage />) },
          { path: "operatore/catalogo", element: lazyPage(<OperatorCatalogPage />) },
          { path: "privacy", element: lazyPage(<PrivacyPage />) },
          { path: "*", element: <NotFoundPage /> },
        ],
      },
    ],
  },
];

export const createRouter = () => createBrowserRouter(routes);
