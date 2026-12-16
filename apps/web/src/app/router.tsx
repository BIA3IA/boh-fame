import { createBrowserRouter } from "react-router";
import { HomePage } from "../features/home/HomePage.tsx";
import { ComingSoon } from "../features/misc/ComingSoon.tsx";
import { NotFoundPage, RouteError } from "../features/misc/NotFoundPage.tsx";
import { PrivacyPage } from "../features/misc/PrivacyPage.tsx";
import { PantriesPage } from "../features/pantry/PantriesPage.tsx";
import { PantryDetailPage } from "../features/pantry/PantryDetailPage.tsx";
import { StoresPage } from "../features/pricing/StoresPage.tsx";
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
      {
        path: "ricette",
        element: <ComingSoon title="Ricette" lead="Catalogo, categorie, difficoltà, tempi e occasioni." milestone="M1" what="Il catalogo con filtri e dettaglio delle ricette." />,
      },
      {
        path: "ricette/:recipeId/:slug?",
        element: <ComingSoon title="Ricetta" lead="Ingredienti, porzioni e costo." milestone="M1" what="Il dettaglio delle ricette." />,
      },
      {
        path: "scegli",
        element: <ComingSoon title="Tre proposte" lead="Boh, scegli tu." milestone="M4" what="Le tre proposte con rimescolamento." />,
      },
      { path: "dispense", element: <PantriesPage /> },
      { path: "dispense/:pantryId", element: <PantryDetailPage /> },
      { path: "negozi", element: <StoresPage /> },
      {
        path: "importa",
        element: <ComingSoon title="Importa ricette" lead="Inserisci una ricetta o incolla dei link." milestone="M1–M2" what="Inserimento manuale (M1) e importazione da URL (M2)." />,
      },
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
      {
        path: "preferiti",
        element: <ComingSoon title="Preferiti" lead="Le ricette che vuoi ritrovare." milestone="M1" what="I preferiti." />,
      },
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
