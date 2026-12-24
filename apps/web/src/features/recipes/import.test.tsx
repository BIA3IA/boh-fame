import type { ImportItem, ImportBatch, ImportedRecipeList, ImportToCheckList, Me, RecipeDraft, RecipeInput, RecipeSummary, SourceRegistry } from "@boh/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { formRows, formRowTexts } from "../../test-utils.tsx";

const upload = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock("../../lib/upload.ts", () => ({ uploadFile: (...args: unknown[]) => upload.fn(...args) }));

const BATCH = "11111111-1111-4111-8111-111111111111";
const ACCOUNT_ME: Me = {
  principalId: "55555555-5555-4555-8555-555555555555",
  kind: "account",
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  account: { provider: "pocketid", email: "persona@example.com" },
  preferences: { locale: "it-IT", theme: "system", version: 0 },
  personalVoice: false,
};
const DRAFT = "22222222-2222-4222-8222-222222222222";
const VIDEO_DRAFT = "44444444-4444-4444-8444-444444444444";

const sources: SourceRegistry = {
  recipeSources: [
    {
      id: "33333333-3333-4333-8333-333333333333",
      key: "giallozafferano",
      name: "GialloZafferano",
      allowedHosts: ["ricette.giallozafferano.it"],
      status: "enabled",
      permissions: { fetchAllowed: true, storePrivateAllowed: true, publishMetadataAllowed: false, publishInstructionsAllowed: false, publishImagesAllowed: false, sendToAIAllowed: false },
      limits: { rateLimitPerMinute: 6, timeoutMs: 10000, maxResponseBytes: 5242880 },
      rightsReference: null,
      reviewedAt: null,
      parserVersion: "jsonld-1",
    },
  ],
  priceProviders: [],
};
const tiktok = {
  ...sources.recipeSources[0]!,
  id: "77777777-7777-4777-8777-777777777777",
  key: "tiktok",
  name: "TikTok",
  allowedHosts: ["www.tiktok.com", "vm.tiktok.com"],
  parserVersion: "tiktok-1",
};
sources.recipeSources.push(tiktok);
const summary = (n: number, over: Partial<RecipeSummary> = {}): RecipeSummary => ({
  id: `8888888${n}-8888-4888-8888-888888888888`,
  slug: `importata-${n}`,
  title: `Importata ${n}`,
  description: null,
  visibility: "public",
  status: "ready",
  isOwn: true,
  isFavorite: false,
  attribution: { sourceKey: "giallozafferano", sourceName: "GialloZafferano", author: "Autrice Finta", url: `https://ricette.giallozafferano.it/Importata-${n}.html` },
  imageUrl: null,
  imageAlt: null,
  categories: ["primi"],
  difficulty: "easy",
  times: { prepMinutes: 10, cookMinutes: 20, restMinutes: null, activeMinutes: null, totalMinutes: 30, totalIsDerived: false },
  yield: { raw: "4 persone", kind: "servings", value: "4" },
  ingredientCount: 3,
  dietary: null,
  ...over,
});
const imported: ImportedRecipeList = { items: [summary(5), summary(4, { imageUrl: "https://img.example.it/foto.jpg", imageAlt: "Importata 4" }), summary(3), summary(2)], total: 5 };
const item = (over: Partial<ImportBatch["items"][number]>): ImportBatch["items"][number] => ({
  id: crypto.randomUUID(),
  position: 0,
  url: "https://ricette.giallozafferano.it/Prova.html",
  status: "queued",
  errorCode: null,
  message: null,
  retryable: false,
  sourceName: "GialloZafferano",
  sourceRatePerMinute: 6,
  title: null,
  draftId: null,
  draftVersion: over.draftId ? 0 : null,
  restorableUntil: null,
  recipeId: null,
  updatesExisting: false,
  bookmarkId: null,
  bookmarkTitle: null,
  updatedAt: new Date().toISOString(),
  ...over,
});
const batch: ImportBatch = {
  id: BATCH,
  status: "done",
  selection: null,
  createdAt: new Date().toISOString(),
  counts: { total: 3, pending: 0, ready: 1, imported: 0, duplicate: 0, failed: 2, cancelled: 0 },
  items: [
    item({ position: 0, status: "ready", title: "Pasta di prova", draftId: DRAFT }),
    item({ position: 1, url: "https://www.altro-sito.it/x", status: "failed", errorCode: "UNSUPPORTED_SOURCE", message: "Questo sito non è ancora importabile. Puoi salvare il link o inserire una tua ricetta." }),
    item({ position: 2, status: "failed", errorCode: "FETCH_TIMEOUT", message: "Il sito non ha risposto in tempo. Riprova tra poco.", retryable: true }),
  ],
};
/** What the server lists in «Da controllare» for these imports: what waits for an answer. */
const toCheckOf = (...batches: ImportBatch[]): ImportToCheckList => {
  const items = batches.flatMap((b) =>
    b.items
      .filter((i) => (i.status === "ready" && i.draftId) || i.status === "queued" || i.status === "running" || (i.status === "failed" && !i.bookmarkId))
      .map((i) => ({ ...i, batchId: b.id, batchCreatedAt: b.createdAt, imageUrl: null, author: null, ingredientLines: i.status === "ready" ? 5 : null, ingredientsToConfirm: i.status === "ready" ? 0 : null })),
  );
  const count = (...s: ImportItem["status"][]) => items.filter((i) => s.includes(i.status)).length;
  return { items, ready: count("ready"), pending: count("queued", "running"), failed: count("failed") };
};
const draft: RecipeDraft = {
  id: DRAFT,
  version: 0,
  status: "ready",
  sourceKey: "giallozafferano",
  sourceName: "GialloZafferano",
  canonicalUrl: "https://ricette.giallozafferano.it/Prova.html",
  author: "Autrice Finta",
  imageUrl: null,
  recipe: {
    title: "Pasta di prova",
    description: null,
    yield: { raw: "una pentola", kind: "unknown", value: null },
    times: { prepMinutes: 10, cookMinutes: 20, restMinutes: null, activeMinutes: null, totalMinutes: null, totalIsDerived: false },
    difficulty: "unknown",
    categories: ["primi"],
    occasions: [],
    attributes: [],
    ingredients: [{ rawText: "200 g di pasta", section: null, name: "pasta", ingredientId: null, quantityKind: "exact", quantityMin: "200", quantityMax: "200", unit: "g", unitText: null, preparationNote: null, optional: false, alternativeGroup: null, scaling: "linear" }],
    steps: [{ section: null, text: "Cuocete.", timerSeconds: null }],
  },
  resolutions: {},
  notes: [{ field: "yield", level: "warning", message: "Non abbiamo capito per quante persone è («una pentola»)." }],
  existingRecipeId: null,
  committedRecipeId: null,
  importedAt: new Date().toISOString(),
  readByAI: false,
  batchId: BATCH,
  restorableUntil: null,
  video: null,
  transcript: null,
  videoUpload: null,
};

const videoDraft: RecipeDraft = {
  ...draft,
  id: VIDEO_DRAFT,
  sourceKey: "tiktok",
  sourceName: "TikTok",
  canonicalUrl: "https://www.tiktok.com/@cuoca.finta/video/7300000000000000001",
  author: "@cuoca.finta",
  notes: [{ field: "ingredients", level: "warning", message: "La didascalia non elenca gli ingredienti: guardali nel video." }],
  video: {
    url: "https://www.tiktok.com/@cuoca.finta/video/7300000000000000001",
    authorName: "@cuoca.finta",
    authorUrl: "https://www.tiktok.com/@cuoca.finta",
    caption: "Pasta al limone in 15 minuti 🍋 ricetta nel video!",
    thumbnailUrl: null,
    extraction: "caption",
  },
};

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
/** 409 DUPLICATE_RECIPE pointing to a public recipe (docs/decisions.md, 18/12/2026). */
const PUBLIC_ID = "66666666-6666-4666-8666-666666666666";
const duplicate = () =>
  json({ error: { code: "DUPLICATE_RECIPE", message: "C'è già.", fieldErrors: {}, details: { recipeId: PUBLIC_ID, title: "Torta di tutti" }, retryable: false, requestId: "r" } }, 409);

const renderAt = (...args: Parameters<typeof renderPage>) => renderPage(...args).calls;

function renderPage(path: string, override?: (url: string, method: string) => Response | undefined) {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const custom = override?.(url, init?.method ?? "GET");
      if (custom) return custom;
      if (url.endsWith("/meta")) return json({ name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: false, name: "PocketID" } });
      // Imports and drafts need an account (docs/decisions.md, «Cosa serve l'account»).
      if (url.endsWith("/me")) return json(ACCOUNT_ME);
      if (url.endsWith("/sources")) return json(sources);
      if (url.endsWith("/recipe-imports/recipes?limit=4")) return json(imported);
      // The same import, seen from the list: an override of the first changes both.
      if (url.includes("/recipe-imports/to-check?")) {
        const own = override?.(`/api/v1/recipe-imports/${BATCH}`, "GET");
        return json(toCheckOf(own?.ok ? ((await own.json()) as ImportBatch) : batch));
      }
      if (url.endsWith(`/recipe-imports/${BATCH}`)) return json(batch);
      if (url.endsWith(`/recipe-drafts/${DRAFT}`)) return json(draft);
      if (url.endsWith(`/recipe-drafts/${VIDEO_DRAFT}`)) return json(videoDraft);
      if (url.endsWith("/ingredients/resolve")) return json({ items: [] });
      return json({ error: { code: "SESSION_REQUIRED", message: "x", fieldErrors: {}, retryable: true, requestId: "r" } }, 401);
    }),
  );
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { calls, router };
}

afterEach(() => {
  vi.unstubAllGlobals();
  // The links typed and not sent are kept for the tab.
  sessionStorage.clear();
});
// jsdom does not scroll: starting an import scrolls to its progress.
Element.prototype.scrollIntoView = () => {};

describe("/importa", () => {
  const nothing = (url: string) =>
    url.includes("/recipe-imports/to-check?")
      ? json({ items: [], ready: 0, pending: 0, failed: 0 } satisfies ImportToCheckList)
      : url.endsWith("/recipe-imports/recipes?limit=4")
        ? json({ items: [], total: 0 })
        : undefined;
  const field = () => screen.findByLabelText<HTMLTextAreaElement>("Il link della ricetta");
  const starts = (url: string, method: string) => (url.endsWith("/sessions/guest") ? json(ACCOUNT_ME) : url.endsWith("/recipe-imports") && method === "POST" ? json(batch, 202) : undefined);
  const toCheck = () => screen.findByRole("region", { name: /^Da controllare/ });
  const failures = () => screen.findByRole("region", { name: /^Non riuscite/ });

  it("the first time shows only the field, where links come from and «Scrivila tu»", async () => {
    const calls = renderAt("/importa", nothing);
    expect(await screen.findByRole("heading", { level: 1, name: "Boh, importa ricette" })).toBeInTheDocument();
    const where = await screen.findByRole("region", { name: "Da dove si importa" });
    expect(within(where).getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["GialloZafferano", "TikTok"]);
    expect(screen.getByRole("heading", { name: "Scrivila tu" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Nuova ricetta" })).toHaveAttribute("href", "/ricette/nuova");
    expect(screen.getByText(/^Le ricette che salvi le leggono tutti/)).toHaveTextContent(/Le foto restano sul sito/);
    await waitFor(() => expect(calls.filter((c) => /to-check|recipes\?limit=4/.test(c.url))).toHaveLength(2));
    // No empty boxes.
    for (const name of [/^Da controllare/, "La tua importazione", "Le ultime che hai importato"]) expect(screen.queryByRole("region", { name })).toBeNull();
  });

  it("imports one link with Enter, and empties the field", async () => {
    const calls = renderAt("/importa", starts);
    const input = await field();
    await userEvent.type(input, "  https://ricette.giallozafferano.it/A.html {enter}");
    expect(await toCheck()).toBeInTheDocument();
    await waitFor(() => expect(input).toHaveValue(""));
    expect(calls.find((c) => c.url.endsWith("/recipe-imports") && c.method === "POST")!.body).toEqual({ urls: ["https://ricette.giallozafferano.it/A.html"] });
  });

  it("says what is missing when «Importa» is pressed with the field empty", async () => {
    const calls = renderAt("/importa");
    const input = await field();
    await userEvent.click(screen.getByRole("button", { name: "Importa" }));
    expect(screen.getByText("Incolla prima il link.")).toBeInTheDocument();
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveFocus();
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    await userEvent.type(input, "h");
    expect(screen.queryByText("Incolla prima il link.")).toBeNull();
  });

  it("takes many links in the same field, one per line, every line sent as pasted", async () => {
    const calls = renderAt("/importa", starts);
    const input = await field();
    await userEvent.click(input);
    await userEvent.paste("https://ricette.giallozafferano.it/A.html\n\nnon è un link\nhttps://ricette.giallozafferano.it/A.html\n");
    // Blank lines do not count; repeats and lines that are not links do, each with its own answer.
    expect(input).toHaveValue("https://ricette.giallozafferano.it/A.html\nnon è un link\nhttps://ricette.giallozafferano.it/A.html");
    expect(input.rows).toBe(3);
    expect(screen.queryByRole("button", { name: "Importa" })).toBeNull();
    // With more than one line Enter adds another.
    await userEvent.type(input, "{enter}");
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: "Importa tutte (3)" }));
    const report = await screen.findByRole("heading", { name: "La tua importazione" });
    // The focus is on how it is going, not lost with the button.
    await waitFor(() => expect(report).toHaveFocus());
    expect(calls.find((c) => c.url.endsWith("/recipe-imports") && c.method === "POST")!.body).toEqual({
      urls: ["https://ricette.giallozafferano.it/A.html", "non è un link", "https://ricette.giallozafferano.it/A.html"],
    });
    expect(input).toHaveValue("");
  });

  it("puts each pasted link on its own line, without the words around it", async () => {
    renderAt("/importa");
    const input = await field();
    await userEvent.click(input);
    await userEvent.paste("Guarda che buona! https://ricette.giallozafferano.it/A.html");
    await userEvent.paste("https://vm.tiktok.com/B/ https://ricette.giallozafferano.it/C.html");
    expect(input).toHaveValue("https://ricette.giallozafferano.it/A.html\nhttps://vm.tiktok.com/B/\nhttps://ricette.giallozafferano.it/C.html");
    expect(screen.getByRole("button", { name: "Importa tutte (3)" })).toBeEnabled();
  });

  it("refuses more than 20 lines, saying how many to take out", async () => {
    renderAt("/importa");
    const input = await field();
    await userEvent.click(input);
    await userEvent.paste(Array.from({ length: 22 }, (_, i) => `https://ricette.giallozafferano.it/R${i}.html`).join("\n"));
    expect(screen.getByText("22 righe: al massimo 20 per volta. Togline 2.")).toBeInTheDocument();
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("button", { name: "Importa tutte (22)" })).toBeDisabled();
  });

  it("counts every pasted line in the report, and splits the rows between what is settled and what waits for an answer", async () => {
    const report: ImportBatch = {
      ...batch,
      status: "running",
      counts: { total: 9, pending: 2, ready: 1, imported: 0, duplicate: 3, failed: 3, cancelled: 0 },
      items: [
        item({ position: 0, status: "ready", title: "Pasta di prova", draftId: DRAFT }),
        item({ position: 1, url: "https://ricette.giallozafferano.it/Coda.html", status: "queued" }),
        item({ position: 2, url: "https://ricette.giallozafferano.it/Lettura.html", status: "queued", message: "Il sito non ha risposto: riproviamo tra poco." }),
        item({ position: 3, status: "duplicate", errorCode: "DUPLICATE_RECIPE", title: "Torta di tutti", recipeId: PUBLIC_ID }),
        item({ position: 4, status: "duplicate", errorCode: "ALREADY_IMPORTED", title: "La mia pasta", recipeId: PUBLIC_ID }),
        item({ position: 5, url: "https://ricette.giallozafferano.it/Prova.html", status: "duplicate", errorCode: "DUPLICATE_IN_BATCH", message: "Questo link c'è già più su." }),
        item({ position: 6, url: "non è un link", sourceName: null, sourceRatePerMinute: null, status: "failed", errorCode: "VALIDATION_FAILED", message: "Questo non sembra un indirizzo web." }),
        item({ position: 7, url: "https://www.altro-sito.it/x", sourceName: null, sourceRatePerMinute: null, status: "failed", errorCode: "UNSUPPORTED_SOURCE", message: "Questo sito non è ancora importabile." }),
        item({ position: 8, status: "failed", errorCode: "PARSE_ERROR", message: "Abbiamo trovato la ricetta ma non riusciamo a leggerla." }),
      ],
    };
    renderAt(`/importa?lotto=${BATCH}`, (url) => (url.endsWith(`/recipe-imports/${BATCH}`) ? json(report) : undefined));
    const panel = await screen.findByRole("region", { name: "La tua importazione" });
    expect(within(panel).getByText("9 link").parentElement).toHaveTextContent(
      "9 link: 2 in coda, 1 pronta, 1 già tua, 1 già nel catalogo, 1 ripetuta, 1 non è un link, 1 non importabile, 1 non riuscita",
    );
    expect(within(panel).getByRole("progressbar", { name: "Pagine lette" })).toHaveAttribute("aria-valuetext", "7 di 9");
    // Nothing left to check: only here.
    const settled = within(panel).getAllByRole("listitem");
    expect(settled).toHaveLength(3);
    expect(settled[0]).toHaveTextContent("Già nel catalogo · qualcuno l'ha importata prima di te");
    expect(within(settled[0]!).getByRole("link", { name: "Apri la ricetta: Torta di tutti" })).toHaveAttribute("href", `/ricette/${PUBLIC_ID}`);
    expect(settled[1]).toHaveTextContent("È già tra le tue ricette, uguale");
    expect(settled[2]).toHaveTextContent("Ripetuta · questo link c'è già più su");
    expect(within(settled[2]!).queryByRole("button")).toBeNull();

    // By what can be done about it: to check, to be read, not read; each with its own count.
    const headings = ["Da controllare 1", "In lettura 2", "Non riuscite 3"];
    await toCheck();
    const groups = headings.map((name) => screen.getByRole("region", { name }));
    expect(screen.getAllByRole("heading", { level: 2, name: /^(Da controllare|In lettura|Non riuscite)/ }).map((h) => h.textContent)).toEqual(headings);
    const rows = groups.flatMap((g) => within(g).getAllByRole("listitem"));
    expect(rows).toHaveLength(6);
    expect(rows[0]).toHaveTextContent("Ingredienti tutti riconosciuti");
    expect(within(rows[0]!).getByRole("link", { name: "Controlla e salva: Pasta di prova" })).toHaveAttribute("href", `/importazioni/${DRAFT}`);
    expect(rows[1]).toHaveTextContent("In coda · GialloZafferano ne legge 6 al minuto");
    expect(rows[2]).toHaveTextContent("In coda · Il sito non ha risposto: riproviamo tra poco.");
    // A line that is not a link: as it was pasted, no link out, only the way to take it off.
    expect(rows[3]).toHaveTextContent("non è un link");
    expect(rows[3]).toHaveTextContent("Questa riga non è un link");
    expect(within(rows[3]!).queryByRole("link")).toBeNull();
    expect(within(rows[3]!).getAllByRole("button").map((x) => x.textContent)).toEqual(["Toglila"]);
    // A site we do not read: save the link as a bookmark, or write the recipe (import.md §3.4).
    // The ways out are the buttons: the sentence does not list them again.
    expect(within(rows[4]!).getByText("Questo sito non è ancora importabile.")).toBeInTheDocument();
    expect(within(rows[4]!).getByRole("button", { name: "Salva il link tra i segnalibri: altro-sito.it/x" })).toHaveTextContent(/^Salva il link$/);
    expect(within(rows[4]!).getByRole("link", { name: "Scrivila tu: altro-sito.it/x" })).toHaveAttribute("href", "/ricette/nuova");
    expect(within(rows[4]!).getByRole("button", { name: "Toglila: altro-sito.it/x" })).toBeInTheDocument();
    expect(rows[5]).toHaveTextContent("Abbiamo trovato la ricetta ma non riusciamo a leggerla.");
    expect(within(rows[5]!).queryByRole("button", { name: /^Riprova/ })).toBeNull();
    expect(within(panel).getByRole("button", { name: "Ferma quelle in coda" })).toBeInTheDocument();
  });

  it("offers a bookmark for a page with only title and image, then says it is saved", async () => {
    const ITEM = "99999999-9999-4999-8999-999999999999";
    const BOOKMARK = "abababab-abab-4bab-8bab-abababababab";
    const titleOnly = (bookmarkId: string | null, bookmarkTitle: string | null = null): ImportBatch => ({
      ...batch,
      counts: { total: 1, pending: 0, ready: 0, imported: 0, duplicate: 0, failed: 1, cancelled: 0 },
      items: [
        item({
          id: ITEM,
          url: "https://ricette.giallozafferano.it/Articolo.html",
          status: "failed",
          errorCode: "TITLE_ONLY",
          title: "Gnocchi di zucca",
          message: "Abbiamo trovato solo titolo e foto: puoi salvarla come segnalibro o scriverla tu.",
          draftId: DRAFT,
          bookmarkId,
          bookmarkTitle,
        }),
      ],
    });
    let saved = false;
    const calls = renderAt(`/importa?lotto=${BATCH}`, (url, method) => {
      if (url.endsWith(`/recipe-imports/${BATCH}`)) return json(saved ? titleOnly(BOOKMARK, "Gnocchi di zucca e salvia") : titleOnly(null));
      if (url.endsWith("/recipe-bookmarks") && method === "POST") {
        saved = true;
        return json({ id: BOOKMARK, url: "https://ricette.giallozafferano.it/Articolo.html", title: "Gnocchi di zucca e salvia", imageUrl: null, siteName: "GialloZafferano", createdAt: new Date().toISOString() }, 201);
      }
      return undefined;
    });
    const region = await failures();
    const row = within(region).getByRole("listitem");
    expect(within(row).getByText("Abbiamo trovato solo titolo e foto.")).toBeInTheDocument();
    // One link: its row says everything, no report over it.
    expect(screen.queryByRole("region", { name: "La tua importazione" })).toBeNull();
    // Not a recipe to check: no «Controlla», no «Riprova».
    expect(within(row).queryByRole("link", { name: /Controlla/ })).toBeNull();
    expect(within(row).queryByRole("button", { name: /Riprova/ })).toBeNull();
    expect(within(row).getByRole("link", { name: "Scrivila tu: Gnocchi di zucca" })).toHaveAttribute("href", "/ricette/nuova?titolo=Gnocchi%20di%20zucca");
    // A way to say no here too, with the same words (§4.3).
    expect(within(row).getByRole("button", { name: "Non la voglio: Gnocchi di zucca" })).toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(within(row).getByRole("button", { name: "Salva il link tra i segnalibri: Gnocchi di zucca" }));
    const field = within(row).getByLabelText("Titolo del segnalibro");
    expect(field).toHaveValue("Gnocchi di zucca");
    expect(field).toHaveFocus();
    await user.type(field, " e salvia");
    await user.click(within(row).getByRole("button", { name: "Salva" }));
    expect(await within(row).findByText(/^Tra i segnalibri/)).toBeInTheDocument();
    expect(calls.find((c) => c.url.endsWith("/recipe-bookmarks") && c.method === "POST")?.body).toEqual({ importItemId: ITEM, title: "Gnocchi di zucca e salvia" });
    // The row now says what happened, with the title as saved; the server's hint is done with.
    expect(row).toHaveTextContent("Gnocchi di zucca e salvia");
    expect(row).toHaveTextContent("Tra i segnalibri: la trovi in «Da completare», tra le tue ricette");
    expect(row).not.toHaveTextContent("Abbiamo trovato solo");
    expect(within(row).queryByRole("button", { name: /^Salva il link/ })).toBeNull();
    // It stays in its place, and is not counted any more.
    expect(within(region).getByRole("heading", { level: 2 })).toHaveTextContent(/^Non riuscite$/);
    expect(within(row).getByRole("link", { name: "Scrivila tu: Gnocchi di zucca e salvia" })).toHaveAttribute("href", `/ricette/nuova?segnalibro=${BOOKMARK}`);
  });

  it("shows the last 4 imported recipes as cards, with «Vedi tutte» when there are more", async () => {
    renderAt("/importa");
    const recent = await screen.findByRole("region", { name: "Le ultime che hai importato" });
    const cards = within(recent).getAllByRole("listitem");
    expect(cards).toHaveLength(4);
    expect(within(cards[0]!).getByRole("link", { name: "Importata 5" })).toHaveAttribute("href", "/ricette/88888885-8888-4888-8888-888888888888/importata-5");
    expect(cards[1]!.querySelector("img")).toHaveAttribute("src", "https://img.example.it/foto.jpg");
    expect(within(recent).getByRole("link", { name: "Vedi tutte" })).toHaveAttribute("href", "/ricette?mie=1");
  });

  it("hides «Vedi tutte» when every import is on the page", async () => {
    renderAt("/importa", (url) => (url.endsWith("/recipe-imports/recipes?limit=4") ? json({ items: [summary(1)], total: 1 }) : undefined));
    const recent = await screen.findByRole("region", { name: "Le ultime che hai importato" });
    expect(within(recent).getAllByRole("listitem")).toHaveLength(1);
    expect(within(recent).queryByRole("link", { name: "Vedi tutte" })).toBeNull();
  });

  it("shows each item's state in plain words, with the right action", async () => {
    renderAt(`/importa?lotto=${BATCH}`);
    expect(await screen.findByRole("heading", { name: "La tua importazione" })).toBeInTheDocument();
    // All read: the bar has nothing more to say.
    expect(screen.queryByRole("progressbar")).toBeNull();
    await toCheck();
    expect(screen.getByRole("link", { name: "Controlla e salva: Pasta di prova" })).toHaveAttribute("href", `/importazioni/${DRAFT}`);
    expect(screen.getByText(/Questo sito non è ancora importabile/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Riprova: / })).toBeInTheDocument();
    // One alone has its own «Riprova» in its row.
    expect(screen.queryByRole("button", { name: /^Riprova le non riuscite/ })).toBeNull();
    expect(document.body.textContent).not.toMatch(/SSRF|UNSUPPORTED_SOURCE|FETCH_TIMEOUT/);
  });

  it("links an item already in the catalog instead of importing it again", async () => {
    const inCatalog: ImportBatch = {
      ...batch,
      counts: { total: 1, pending: 0, ready: 0, imported: 0, duplicate: 1, failed: 0, cancelled: 0 },
      items: [item({ status: "duplicate", errorCode: "DUPLICATE_RECIPE", message: "Qualcuno l'ha importata prima di te: aprila da qui.", title: "Torta di tutti", recipeId: PUBLIC_ID })],
    };
    renderAt(`/importa?lotto=${BATCH}`, (url) => (url.endsWith(`/recipe-imports/${BATCH}`) ? json(inCatalog) : undefined));
    expect(await screen.findByText(/^Già nel catalogo/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Apri la ricetta: Torta di tutti" })).toHaveAttribute("href", `/ricette/${PUBLIC_ID}`);
  });

  it("answers a single link already in the catalog with «C'è già: apri la ricetta»", async () => {
    renderAt("/importa", (url, method) =>
      url.endsWith("/sessions/guest") ? json(ACCOUNT_ME) : url.endsWith("/recipe-imports") && method === "POST" ? duplicate() : undefined,
    );
    await userEvent.type(await field(), "https://ricette.giallozafferano.it/Torta.html");
    await userEvent.click(screen.getByRole("button", { name: "Importa" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/C'è già: apri la ricetta «Torta di tutti»/);
    expect(within(alert).getByRole("link", { name: "apri la ricetta" })).toHaveAttribute("href", `/ricette/${PUBLIC_ID}`);
  });
});

describe("«Da controllare» (docs/algoritmi/import.md §4.2)", () => {
  const OLDER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const importOf = (id: string, minutesAgo: number, ...items: ImportItem[]): ImportBatch => {
    const n = (...s: ImportItem["status"][]) => items.filter((i) => s.includes(i.status)).length;
    const pending = n("queued", "running");
    return {
      ...batch,
      id,
      status: pending ? "running" : "done",
      createdAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
      counts: { total: items.length, pending, ready: n("ready"), imported: n("imported"), duplicate: n("duplicate"), failed: n("failed"), cancelled: n("cancelled") },
      items,
    };
  };
  /** A server with several imports: the list, each import, and the three answers on a row. */
  function server(...batches: ImportBatch[]) {
    const change = (itemId: string, over: Partial<ImportItem>) => {
      const at = batches.findIndex((b) => b.items.some((i) => i.id === itemId));
      const b = batches[at]!;
      batches[at] = importOf(b.id, 0, ...b.items.map((i) => (i.id === itemId ? { ...i, ...over, updatedAt: new Date(Date.now() + 1000).toISOString() } : i)));
      batches[at].createdAt = b.createdAt;
      return batches[at];
    };
    const handler = (url: string): Response | undefined => {
      if (url.includes("/recipe-imports/to-check?")) return json(toCheckOf(...batches));
      const answer = /recipe-imports\/items\/([0-9a-f-]+)\/(stop|dismiss)$/.exec(url);
      if (answer) return json(change(answer[1]!, answer[2] === "stop" ? { status: "cancelled" } : { status: "cancelled", errorCode: "DISMISSED", message: null, retryable: false }));
      const one = batches.find((b) => url.includes(`/recipe-imports/${b.id}`));
      if (!one) return undefined;
      return json(url.endsWith("/retry") ? change(one.items.find((i) => i.status === "failed")!.id, { status: "queued", errorCode: null, message: null, retryable: false }) : one);
    };
    return { batches, change, handler };
  }
  const list = () => screen.findByRole("region", { name: /^Da controllare/ });
  const queue = () => screen.findByRole("region", { name: /^In lettura/ });
  const failures = () => screen.findByRole("region", { name: /^Non riuscite/ });
  const titles = (region: HTMLElement) => within(region).getAllByRole("listitem").map((row) => row.querySelector("p")!.textContent);
  const timedOut = { status: "failed", errorCode: "FETCH_TIMEOUT", message: "Il sito non ha risposto in tempo. Riprova tra poco.", retryable: true } as const;

  it("shows what waits from every import, with what is missing in each draft", async () => {
    const drafts = { items: [
      { ...item({ status: "ready", title: "Lasagne finte", draftId: DRAFT }), imageUrl: "https://img.example.it/l.jpg", ingredientLines: 9, ingredientsToConfirm: 2 },
      { ...item({ status: "ready", title: "Zuppa finta", draftId: VIDEO_DRAFT, updatesExisting: true }), imageUrl: null, ingredientLines: 0, ingredientsToConfirm: 0 },
    ].map((i, n) => ({ ...i, batchId: n ? OLDER : BATCH, batchCreatedAt: new Date(Date.now() - n * 60_000).toISOString(), author: null })), ready: 2, pending: 0, failed: 0 } satisfies ImportToCheckList;
    renderAt("/importa", (url) => (url.includes("/to-check?") ? json(drafts) : undefined));
    const region = await list();
    expect(within(region).getByRole("heading", { level: 2 })).toHaveTextContent("Da controllare 2");
    const rows = within(region).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("2 ingredienti da confermare");
    expect(rows[0]!.querySelector("img")).toHaveAttribute("src", "https://img.example.it/l.jpg");
    expect(within(rows[0]!).getByRole("link", { name: /l'originale di Lasagne finte/ })).toHaveAttribute("href", "https://ricette.giallozafferano.it/Prova.html");
    // The source stops serving the photo: the flat tile, never a broken image.
    fireEvent.error(rows[0]!.querySelector("img")!);
    expect(rows[0]!.querySelector("img")).toBeNull();
    expect(rows[1]).toHaveTextContent("Mancano gli ingredienti · aggiorna una ricetta che hai già");
    // Without an import in the address there is no report.
    expect(screen.queryByRole("region", { name: "La tua importazione" })).toBeNull();
  });

  it("follows a page being read and says aloud how it ended", async () => {
    const reading = item({ url: "https://ricette.giallozafferano.it/Risotto-di-prova.html", status: "running" });
    const { change, handler } = server(importOf(BATCH, 0, reading));
    renderAt(`/importa?lotto=${BATCH}`, handler);
    const row = within(await queue()).getByRole("listitem");
    expect(row).toHaveTextContent("La sto leggendo…");
    // Whoever is on its button when it moves to «Da controllare» goes with it.
    within(row).getByRole("button", { name: "Ferma: Risotto di prova" }).focus();
    change(reading.id, { status: "ready", title: "Risotto di prova", draftId: DRAFT, draftVersion: 0 });
    // Asked again by itself after two seconds.
    const ready = await screen.findByRole("link", { name: "Controlla e salva: Risotto di prova" }, { timeout: 5000 });
    expect(within(await list()).getByRole("listitem")).toContainElement(ready);
    expect(screen.queryByRole("region", { name: /^In lettura/ })).toBeNull();
    expect(ready.closest("li")!.contains(document.activeElement)).toBe(true);
    const said = await screen.findByText("Pronta da controllare: Risotto di prova.");
    expect(said).toHaveAttribute("role", "status");
  });

  it("«Ferma» stops one page, which stays saying so", async () => {
    const reading = item({ url: "https://ricette.giallozafferano.it/Risotto-di-prova.html", status: "queued" });
    const { handler } = server(importOf(BATCH, 0, reading));
    const calls = renderAt("/importa", handler);
    const row = within(await queue()).getByRole("listitem");
    await userEvent.click(within(row).getByRole("button", { name: "Ferma: Risotto di prova" }));
    await waitFor(() => expect(row).toHaveTextContent("Fermata"));
    expect(calls.some((c) => c.method === "POST" && c.url.endsWith(`/recipe-imports/items/${reading.id}/stop`))).toBe(true);
    await waitFor(() => expect(row.contains(document.activeElement)).toBe(true));
    expect(within(row).queryByRole("button")).toBeNull();
  });

  it("a page that did not work can be tried again", async () => {
    const failed = item({ url: "https://ricette.giallozafferano.it/Risotto-di-prova.html", ...timedOut });
    const { handler } = server(importOf(BATCH, 0, failed));
    const calls = renderAt("/importa", handler);
    const row = within(await failures()).getByRole("listitem");
    expect(row).toHaveTextContent("Il sito non ha risposto in tempo. Riprova tra poco.");
    await userEvent.click(within(row).getByRole("button", { name: "Riprova: Risotto di prova" }));
    const again = within(await queue()).getByRole("listitem");
    expect(within(again).getByText(/^In coda/)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: /^Non riuscite/ })).toBeNull();
    expect(screen.getByText("Di nuovo in coda: Risotto di prova.")).toHaveAttribute("role", "status");
    expect(calls.find((c) => c.url.endsWith(`/recipe-imports/${BATCH}/retry`))!.body).toEqual({ itemIds: [failed.id] });
    await waitFor(() => expect(again.contains(document.activeElement)).toBe(true));
  });

  it("«Toglila» takes a failure away for good, says so, and the focus goes to the list", async () => {
    const failed = item({ url: "https://ricette.giallozafferano.it/Risotto-di-prova.html", ...timedOut });
    const { handler } = server(importOf(BATCH, 0, failed), importOf(OLDER, 5, item({ status: "ready", title: "Pasta di prova", draftId: DRAFT })));
    const calls = renderAt("/importa", handler);
    await userEvent.click(within(await failures()).getByRole("button", { name: "Toglila: Risotto di prova" }));
    expect(await screen.findByText("Tolta: Risotto di prova.")).toHaveAttribute("role", "status");
    expect(calls.some((c) => c.method === "POST" && c.url.endsWith(`/recipe-imports/items/${failed.id}/dismiss`))).toBe(true);
    await waitFor(() => expect(within(screen.getByRole("region", { name: /^Da controllare/ })).getAllByRole("listitem")).toHaveLength(1));
    await waitFor(() => expect(screen.getByRole("heading", { name: /^Da controllare/ })).toHaveFocus());
    cleanup();
    // After a reload too: the server does not list it any more.
    renderAt("/importa", handler);
    expect(within(await list()).getAllByRole("listitem")).toHaveLength(1);
    expect(screen.queryByText(/Risotto di prova/)).toBeNull();
  });

  it("the last row taken away leaves the focus on the link field, not nowhere", async () => {
    const failed = item({ url: "https://ricette.giallozafferano.it/Risotto-di-prova.html", ...timedOut });
    const { handler } = server(importOf(BATCH, 0, failed));
    renderAt("/importa", handler);
    await userEvent.click(within(await failures()).getByRole("button", { name: "Toglila: Risotto di prova" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: /^Non riuscite/ })).toBeNull());
    await waitFor(() => expect(screen.getByLabelText("Il link della ricetta")).toHaveFocus());
  });

  it("asks for the rows after the first 20 only when wanted", async () => {
    const all = Array.from({ length: 23 }, (_, n) => item({ position: n, status: "ready", title: `Ricetta ${n + 1}`, draftId: crypto.randomUUID() }));
    const whole = toCheckOf(importOf(BATCH, 0, ...all));
    const calls = renderAt("/importa", (url) => {
      const limit = /to-check\?limit=(\d+)/.exec(url)?.[1];
      return limit ? json({ ...whole, items: whole.items.slice(0, Number(limit)) }) : undefined;
    });
    const region = await list();
    expect(within(region).getByRole("heading", { level: 2 })).toHaveTextContent("Da controllare 20");
    expect(within(region).getAllByRole("listitem")).toHaveLength(20);
    await userEvent.click(within(region).getByRole("button", { name: "Mostra le altre 3" }));
    // From the last row, «Tab» goes to the first new one.
    expect(within(region).getAllByRole("listitem")[19]!.contains(document.activeElement)).toBe(true);
    await waitFor(() => expect(within(region).getAllByRole("listitem")).toHaveLength(23));
    expect(calls.at(-1)!.url).toContain("limit=40");
    expect(within(region).getByRole("heading", { level: 2 })).toHaveTextContent("Da controllare 23");
    expect(within(region).queryByRole("button", { name: /^Mostra/ })).toBeNull();
  });

  it("asks for all of them at once, up to the 100 the page holds; past those it says when they come", async () => {
    const all = Array.from({ length: 104 }, (_, n) => item({ position: n, status: "failed", title: `Ricetta ${n + 1}`, message: "Non riuscita" }));
    const whole = toCheckOf(importOf(BATCH, 0, ...all));
    const calls = renderAt("/importa", (url) => {
      const limit = /to-check\?limit=(\d+)/.exec(url)?.[1];
      return limit ? json({ ...whole, items: whole.items.slice(0, Number(limit)) }) : undefined;
    });
    await userEvent.click(within(await failures()).getByRole("button", { name: "Mostrane altre 80" }));
    expect(await screen.findByText("Ce ne sono altre 4: compaiono quando hai risposto a queste.")).toBeInTheDocument();
    expect(calls.at(-1)!.url).toContain("limit=100");
    expect(within(await failures()).getAllByRole("listitem")).toHaveLength(100);
  });

  const page = (n: number, status: "queued" | "running" = "queued") => item({ position: n, url: `https://ricette.giallozafferano.it/Pagina-numero-${"abcdef"[n]}.html`, status });

  it("puts the drafts first, then the queue as it is read, then the failures, whatever import they come from", async () => {
    const { handler } = server(
      importOf(BATCH, 0, { ...item({ position: 0, title: "Fallita nuova", ...timedOut }) }, page(1), item({ position: 2, status: "ready", title: "Pronta nuova", draftId: DRAFT })),
      importOf(OLDER, 9, item({ position: 0, status: "ready", title: "Pronta vecchia", draftId: VIDEO_DRAFT }), page(2), item({ position: 3, title: "Fallita vecchia", ...timedOut })),
    );
    renderAt("/importa", handler);
    expect(titles(await list())).toEqual(["Pronta nuova", "Pronta vecchia"]);
    expect(titles(await queue())).toEqual(["Pagina numero c", "Pagina numero b"]);
    expect(titles(await failures())).toEqual(["Fallita nuova", "Fallita vecchia"]);
    // Three or fewer: all in sight.
    expect(document.querySelector("details")).toBeNull();
  });

  it("folds a queue of more than 3 behind the page being read, and keeps it folded while it empties", async () => {
    const pages = [page(0, "running"), page(1), page(2), page(3), page(4)];
    const { change, handler } = server(importOf(BATCH, 0, ...pages));
    renderAt("/importa", handler);
    const region = await queue();
    expect(within(region).getByRole("heading", { level: 2 })).toHaveTextContent("In lettura 5");
    const summary = within(region).getByText("Altre 4 in coda").closest("summary")!;
    const fold = summary.closest("details")!;
    expect(fold).not.toHaveAttribute("open");
    // The pace is said once, on the fold.
    expect(summary).toHaveTextContent("GialloZafferano ne legge 6 al minuto");
    expect(fold.querySelectorAll("li")).toHaveLength(4);
    expect(within(fold).getAllByText("In coda", { exact: true })).toHaveLength(4);
    expect(titles(region)[0]).toBe("La sto leggendo…");

    // One stopped inside stays there, not counted.
    await userEvent.click(summary);
    await userEvent.click(within(fold).getByRole("button", { name: "Ferma: Pagina numero c" }));
    await waitFor(() => expect(summary).toHaveTextContent("Altre 3 in coda"));
    expect(fold.querySelectorAll("li")).toHaveLength(4);
    await waitFor(() => expect(within(fold).getByText("Fermata").closest("li")!.contains(document.activeElement)).toBe(true));

    // Read one after the other: the next comes out of the fold, which does not open by itself.
    change(pages[0]!.id, { status: "ready", title: "Prima letta", draftId: DRAFT, draftVersion: 0 });
    change(pages[1]!.id, { status: "running" });
    expect(await within(await list()).findByText("Prima letta", {}, { timeout: 5000 })).toBeInTheDocument();
    expect(within(region).getByText("Altre 2 in coda")).toBeInTheDocument();
    expect(within(region).getByRole("heading", { level: 2 })).toHaveTextContent("In lettura 3");
  }, 15_000);

  const slow = { timeout: 5000 };
  const risotto = (over: Partial<ImportItem> = {}) => item({ url: "https://ricette.giallozafferano.it/Risotto-di-prova.html", status: "running", ...over });
  const saved = { status: "duplicate", recipeId: PUBLIC_ID, title: "Risotto di prova" } as const;
  const liveRegion = () => screen.getAllByRole("status").find((el) => el.classList.contains("visually-hidden"))!;

  it("a page of another import that turns out to be a recipe already keeps its row, says so, and leads there", async () => {
    const mine = risotto();
    const { change, handler } = server(importOf(BATCH, 0, page(1)), importOf(OLDER, 5, mine));
    const { router } = renderPage(`/importa?lotto=${BATCH}`, handler);
    const row = within(await queue()).getAllByRole("listitem")[0]!;
    within(row).getByRole("button", { name: "Ferma: Risotto di prova" }).focus();
    change(mine.id, saved);
    expect(await screen.findByText("È già tra le tue ricette: Risotto di prova.", {}, slow)).toHaveAttribute("role", "status");
    // The same row, still in its place: the focus that was in it did not fall.
    expect(row).toBeInTheDocument();
    expect(row).toHaveTextContent("È già tra le tue ricette, uguale");
    expect(within(row).getByRole("link", { name: "Apri la ricetta: Risotto di prova" })).toHaveAttribute("href", `/ricette/${PUBLIC_ID}`);
    expect(within(await queue()).getByRole("heading", { level: 2 })).toHaveTextContent(/^In lettura 1$/);
    expect(router.state.location.search).toBe(`?lotto=${BATCH}`);
  }, 15_000);

  it("how it ended is asked again, not taken from what this page knew of its import", async () => {
    const mine = risotto(timedOut);
    const { change, handler } = server(importOf(BATCH, 0, page(1)), importOf(OLDER, 5, mine));
    const { calls, router } = renderPage(`/importa?lotto=${OLDER}`, handler);
    await failures();
    await waitFor(() => expect(calls.some((c) => c.url.endsWith(`/recipe-imports/${OLDER}`))).toBe(true));
    await act(() => router.navigate(`/importa?lotto=${BATCH}`));
    // Retried from another device.
    change(mine.id, { status: "running", errorCode: null, message: null, retryable: false });
    await waitFor(async () => expect(within(await queue()).getAllByRole("listitem")).toHaveLength(2), slow);
    const row = within(await queue()).getAllByRole("listitem")[0]!;
    change(mine.id, saved);
    await waitFor(() => expect(row).toHaveTextContent("È già tra le tue ricette, uguale"), slow);
    expect(liveRegion()).toHaveTextContent("È già tra le tue ricette: Risotto di prova.");
  }, 15_000);

  it("when nothing is being read any more the heading does not say it is", async () => {
    const mine = risotto();
    const { change, handler } = server(importOf(BATCH, 0, item({ position: 0, status: "ready", title: "Pasta di prova", draftId: DRAFT })), importOf(OLDER, 5, mine));
    renderAt(`/importa?lotto=${BATCH}`, handler);
    const region = await queue();
    change(mine.id, saved);
    await waitFor(() => expect(within(region).getByRole("heading", { level: 2 })).toHaveTextContent(/^Appena finite$/), slow);
    expect(within(region).getByRole("listitem")).toHaveTextContent("È già tra le tue ricette, uguale");
  }, 15_000);

  it("the same without an import in the address, which then remembers it for a reload", async () => {
    const mine = risotto();
    const { change, handler } = server(importOf(BATCH, 0, page(1)), importOf(OLDER, 5, mine));
    const { router } = renderPage("/importa", handler);
    const row = within(await queue()).getAllByRole("listitem")[0]!;
    change(mine.id, { ...saved, errorCode: "DUPLICATE_RECIPE" });
    expect(await screen.findByText("Già nel catalogo: Risotto di prova.", {}, slow)).toHaveAttribute("role", "status");
    expect(row).toHaveTextContent("Già nel catalogo · qualcuno l'ha importata prima di te");
    expect(router.state.location.search).toBe(`?lotto=${OLDER}`);
    // Said once: the row has it, the report would repeat it.
    expect(screen.queryByRole("region", { name: "La tua importazione" })).toBeNull();
    cleanup();
    renderAt(`/importa?lotto=${OLDER}`, handler);
    const report = await screen.findByRole("region", { name: "La tua importazione" });
    expect(within(report).getByRole("link", { name: "Apri la ricetta: Risotto di prova" })).toBeInTheDocument();
  }, 15_000);

  it("in the import on screen it moves to the report, once", async () => {
    const mine = risotto();
    const { change, handler } = server(importOf(BATCH, 0, mine));
    renderAt(`/importa?lotto=${BATCH}`, handler);
    await queue();
    change(mine.id, saved);
    const report = await screen.findByRole("region", { name: "La tua importazione" }, slow);
    expect(within(report).getByRole("listitem")).toHaveTextContent("È già tra le tue ricette, uguale");
    expect(screen.queryByRole("region", { name: /^In lettura/ })).toBeNull();
    expect(screen.getAllByRole("link", { name: "Apri la ricetta: Risotto di prova" })).toHaveLength(1);
  }, 15_000);

  it("an answer to one row of an import does not hide how the others end", async () => {
    const pasta = item({ position: 0, status: "ready", title: "Pasta di prova", draftId: DRAFT });
    const mine = risotto({ position: 1 });
    const { change, handler } = server(importOf(BATCH, 0, pasta, mine));
    renderAt("/importa", (url) => {
      if (!url.endsWith(`/recipe-drafts/${DRAFT}/discard`)) return handler(url);
      change(pasta.id, { status: "cancelled", errorCode: "DISCARDED", draftVersion: 1 });
      return json({ ...draft, status: "discarded", version: 1 });
    });
    await userEvent.click(within(await list()).getByRole("button", { name: "Non la voglio: Pasta di prova" }));
    await screen.findByRole("button", { name: "Rimettila: Pasta di prova" });
    const row = within(await queue()).getByRole("listitem");
    change(mine.id, saved);
    await waitFor(() => expect(row).toHaveTextContent("È già tra le tue ricette, uguale"), slow);
    expect(row).toBeInTheDocument();
    expect(within(row).getByRole("link", { name: "Apri la ricetta: Risotto di prova" })).toBeInTheDocument();
    expect(liveRegion()).toHaveTextContent("È già tra le tue ricette: Risotto di prova.");
  }, 15_000);

  it("a page imported again while it was being read leaves without a word: the newer row speaks", async () => {
    const mine = risotto();
    const older = importOf(OLDER, 5, mine);
    const { batches, handler } = server(importOf(BATCH, 0, page(1)), older);
    let gone = false;
    renderAt("/importa", (url) => {
      if (!gone) return handler(url);
      if (url.includes("/to-check?")) return json(toCheckOf(batches[0]!));
      return url.endsWith(`/recipe-imports/${OLDER}`) ? json({ ...older, status: "done", items: [] }) : handler(url);
    });
    expect(within(await queue()).getAllByRole("listitem")).toHaveLength(2);
    gone = true;
    await waitFor(() => expect(within(screen.getByRole("region", { name: /^In lettura/ })).getAllByRole("listitem")).toHaveLength(1), slow);
    expect(liveRegion()).toBeEmptyDOMElement();
  }, 15_000);

  it("a queued page pushed out of the rows asked for stays, and is counted once", async () => {
    const [first, second] = [page(1), page(2)];
    const { batches, handler } = server(importOf(BATCH, 0, first, second));
    let pushed = false;
    renderAt("/importa", (url) => {
      if (!url.includes("/to-check?") || !pushed) return handler(url);
      const all = toCheckOf(batches[0]!);
      return json({ ...all, items: all.items.slice(0, 1) });
    });
    await queue();
    pushed = true;
    // Two rounds: the list without it, then its import that still has it in the queue.
    await new Promise((r) => setTimeout(r, 4500));
    const region = await queue();
    expect(within(region).getAllByRole("listitem")).toHaveLength(2);
    expect(within(region).getByRole("heading", { level: 2 })).toHaveTextContent(/^In lettura 2$/);
    expect(within(region).queryByRole("button", { name: /^Mostra/ })).toBeNull();
  }, 15_000);

  it("the same words twice in a row are said twice", async () => {
    // Two pages with the same name, on different addresses.
    const failed = [1, 2].map((position) => item({ position, url: `https://ricette.giallozafferano.it/${position}/Risotto-di-prova.html`, ...timedOut }));
    const { handler } = server(importOf(BATCH, 0, ...failed));
    renderAt("/importa", handler);
    const away = async () => userEvent.click((await screen.findAllByRole("button", { name: "Toglila: Risotto di prova" }))[0]!);
    await away();
    await waitFor(() => expect(liveRegion()).toHaveTextContent("Tolta: Risotto di prova."));
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Toglila: Risotto di prova" })).toHaveLength(1));
    // A live region is read only when its text changes.
    const first = liveRegion().textContent;
    await away();
    await waitFor(() => expect(liveRegion().textContent).not.toBe(first));
    expect(liveRegion()).toHaveTextContent("Tolta: Risotto di prova.");
  });

  it("an import of one link stopped by hand says «Fermata», not «Finita»", async () => {
    const { handler } = server(importOf(BATCH, 0, risotto({ status: "cancelled" })));
    renderAt(`/importa?lotto=${BATCH}`, handler);
    const report = await screen.findByRole("region", { name: "La tua importazione" });
    expect(within(report).getAllByText("Fermata")).toHaveLength(2);
    expect(within(report).queryByText("Finita")).toBeNull();
  });

  it("an import whose links were all imported again says so, instead of nothing", async () => {
    const { handler } = server(importOf(OLDER, 5));
    renderAt(`/importa?lotto=${OLDER}`, handler);
    expect(await screen.findByText("Questi link li hai importati di nuovo")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "La tua importazione" })).toBeNull();
  });
});

describe("/importazioni/:draftId", () => {
  it("a number without a unit is asked beside the doses, and one tap answers", async () => {
    const bare = { ...draft, recipe: { ...(draft.recipe as object), yield: { raw: "32", kind: "unknown", value: null } }, notes: [{ field: "yield", level: "warning", message: "La fonte scrive solo «32»: sono persone o pezzi?" }] };
    renderAt(`/importazioni/${DRAFT}`, (url, method) => (url.endsWith(`/recipe-drafts/${DRAFT}`) && method === "GET" ? json(bare) : undefined));
    expect(await screen.findByText("Sono persone o pezzi?", {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByLabelText("Dosi a parole")).toHaveValue("32");
    await userEvent.click(screen.getByRole("radio", { name: "Pezzi" }));
    expect(screen.getByLabelText("Quanti pezzi")).toHaveValue("32");
    expect(screen.queryByText("Sono persone o pezzi?")).toBeNull();
  });

  it("a site that signs with its own name is written once", async () => {
    renderAt(`/importazioni/${DRAFT}`, (url, method) => (url.endsWith(`/recipe-drafts/${DRAFT}`) && method === "GET" ? json({ ...draft, author: "Giallozafferano " }) : undefined));
    expect(await screen.findByRole("heading", { name: "Da GialloZafferano" }, { timeout: 5000 })).toBeInTheDocument();
  });

  it("shows the source, what to check, and the prefilled form", async () => {
    renderAt(`/importazioni/${DRAFT}`);
    // The review page is a lazy chunk: under a loaded machine its first render takes more than 1 s.
    expect(await screen.findByRole("heading", { level: 1, name: "Controlla e salva" }, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Apri la ricetta originale" })).toHaveAttribute("href", draft.canonicalUrl);
    expect(screen.getByText(/Autrice Finta/)).toBeInTheDocument();
    // The title, then what to check, then the source in one closed row.
    const notes = screen.getByRole("region", { name: "Da controllare (1)" });
    const source = screen.getByRole("heading", { name: "Da GialloZafferano\u00a0· Autrice Finta" });
    expect(screen.getByLabelText("Titolo").compareDocumentPosition(notes) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(notes.compareDocumentPosition(source) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(source.closest("details")).not.toHaveAttribute("open");
    // The reason is said once; by the field, a few words. Its button goes to the field itself.
    expect(within(notes).getByText(/una pentola/)).toBeInTheDocument();
    expect(screen.getAllByText(/Non abbiamo capito per quante persone/)).toHaveLength(1);
    expect(screen.getByText("Per quante persone è?")).toBeInTheDocument();
    await userEvent.click(within(notes).getByRole("button", { name: "Dosi" }));
    expect(screen.getByLabelText("Dosi a parole")).toHaveFocus();
    expect(screen.getByLabelText("Titolo")).toHaveValue("Pasta di prova");
    expect(formRowTexts("Ingredienti")).toEqual(["200 g di pasta", ""]);
    expect(screen.getByRole("button", { name: "Salva nel catalogo" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Salva per dopo" })).toBeEnabled();
    expect(screen.getByText("Nel catalogo la leggono tutti")).toBeInTheDocument();
  });

  it("says when an AI read the page, with the page one tap away", async () => {
    renderAt(`/importazioni/${DRAFT}`, (url, method) => (url.endsWith(`/recipe-drafts/${DRAFT}`) && method === "GET" ? json({ ...draft, readByAI: true }) : undefined));
    const band = (await screen.findByText("Letta dall'AI: controlla dosi e tempi con la pagina originale.")).closest<HTMLElement>('[role="note"]')!;
    expect(within(band).getByRole("link", { name: "Apri la ricetta originale" })).toHaveAttribute("href", draft.canonicalUrl);
    // The card below doesn't deny the band.
    await userEvent.type(screen.getByLabelText("Dosi a parole"), " grande");
    expect(await screen.findByRole("heading", { name: "Nessun altro dubbio" })).toBeInTheDocument();
    expect(screen.queryByText("Niente di urgente da controllare")).not.toBeInTheDocument();
  });

  it("needs a category to save: proposed when inferred, asked with a tap when not (docs/algoritmi/import.md §6.2)", async () => {
    const noCategory: RecipeDraft = {
      ...draft,
      recipe: { ...(draft.recipe as RecipeInput), categories: [] },
      resolutions: { categories: { original: "Ricette della nonna", method: "category-map", status: "unresolved" } },
    };
    const calls = renderAt(`/importazioni/${DRAFT}`, (url, method) =>
      url.endsWith(`/recipe-drafts/${DRAFT}`) && method === "GET"
        ? json(noCategory)
        : url.endsWith(`/recipe-drafts/${DRAFT}/commit`)
          ? json({ recipeId: PUBLIC_ID, slug: "pasta-di-prova", outcome: "created" })
          : url.endsWith(`/recipe-drafts/${DRAFT}`) && method === "PATCH"
            ? json(noCategory)
            : undefined,
    );
    await screen.findByRole("heading", { level: 1, name: "Controlla e salva" }, { timeout: 5000 });
    const categoria = screen.getByRole("group", { name: "Che piatto è?" });
    expect(within(categoria).getByText("La fonte non la dice in modo chiaro: sceglila tu.")).toBeInTheDocument();

    // «Salva per dopo» still works without it.
    await userEvent.click(screen.getByRole("button", { name: "Salva per dopo" }));
    expect(await screen.findByText(/Bozza salvata/)).toBeInTheDocument();
    // Saving without a category stays on the page, says why next to it, and goes there.
    await userEvent.click(screen.getByRole("button", { name: "Salva nel catalogo" }));
    expect(await within(categoria).findByRole("alert")).toHaveTextContent("Scegli una categoria: per salvare una ricetta importata serve");
    expect(calls.some((c) => c.url.endsWith("/commit"))).toBe(false);
    await vi.waitFor(() => expect(document.activeElement).toBe(within(categoria).getByRole("button", { name: "Antipasti" })));
    // One tap, and it saves with it.
    await userEvent.click(within(categoria).getByRole("button", { name: "Secondi" }));
    expect(within(categoria).queryByRole("alert")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Salva nel catalogo" }));
    await vi.waitFor(() => expect(calls.some((c) => c.url.endsWith("/commit"))).toBe(true));
    const sent = calls.find((c) => c.url.endsWith("/commit"))!.body as { recipe: RecipeInput };
    expect(sent.recipe.categories).toEqual(["secondi"]);
  });

  it("proposes the inferred category and saves it as it is", async () => {
    renderAt(`/importazioni/${DRAFT}`);
    await screen.findByRole("heading", { level: 1, name: "Controlla e salva" }, { timeout: 5000 });
    const categoria = screen.getByRole("group", { name: "Che piatto è?" });
    expect(within(categoria).getByRole("button", { name: /Primi/ })).toHaveAttribute("aria-pressed", "true");
    expect(within(categoria).queryByText("Serve per salvarla: scegline una.")).toBeNull();
  });

  it("leads to the next draft of the same import, «Prossima da controllare»", async () => {
    const OTHER = "99999999-9999-4999-8999-999999999999";
    const two: ImportBatch = {
      ...batch,
      items: [
        item({ position: 0, status: "ready", title: "Prima", draftId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }),
        item({ position: 1, status: "ready", title: "Pasta di prova", draftId: DRAFT }),
        item({ position: 2, status: "imported", title: "Già salvata", recipeId: PUBLIC_ID }),
        item({ position: 3, status: "ready", title: "Pasta dopo", draftId: OTHER }),
      ],
    };
    const calls = renderAt(`/importazioni/${DRAFT}`, (url, method) =>
      url.endsWith(`/recipe-imports/${BATCH}`)
        ? json(two)
        : url.endsWith(`/recipe-drafts/${DRAFT}/commit`) && method === "POST"
          ? json({ recipeId: PUBLIC_ID, slug: "pasta-di-prova", outcome: "created" })
          : url.endsWith(`/recipe-drafts/${OTHER}`)
            ? json({ ...draft, id: OTHER, recipe: { ...(draft.recipe as RecipeInput), title: "Pasta dopo" } })
            : undefined,
    );
    const next = await screen.findByRole("region", { name: "Ne restano altre 2 da controllare" }, { timeout: 5000 });
    expect(next).toHaveTextContent("Salvandola o scartandola passi alla prossima, «Pasta dopo».");
    expect(within(next).getByRole("link", { name: "Salta, passa alla prossima" })).toHaveAttribute("href", `/importazioni/${OTHER}`);
    // Skipping with changes not saved asks first, once.
    await userEvent.type(screen.getByRole("textbox", { name: "Titolo" }), " bis");
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    await userEvent.click(within(next).getByRole("link", { name: "Salta, passa alla prossima" }));
    expect(confirm).toHaveBeenCalledOnce();
    expect(screen.getByRole("textbox", { name: "Titolo" })).toHaveValue("Pasta di prova bis");
    // Saving opens the next draft, saying the saved one is in the catalog.
    await userEvent.click(screen.getByRole("button", { name: "Salva nel catalogo" }));
    const status = await screen.findByText(/«Pasta di prova bis» è salvata nel catalogo/);
    expect(within(status.closest<HTMLElement>("[role=status]")!).getByRole("link", { name: "Apri la ricetta salvata" })).toHaveAttribute("href", `/ricette/${PUBLIC_ID}/pasta-di-prova`);
    expect(await screen.findByRole("textbox", { name: "Titolo" })).toHaveValue("Pasta dopo");
    expect(calls.some((c) => c.url.endsWith(`/recipe-drafts/${OTHER}`))).toBe(true);
  });

  it("opens the saved recipe when no other draft is left to check", async () => {
    renderAt(`/importazioni/${DRAFT}`, (url, method) =>
      url.endsWith(`/recipe-drafts/${DRAFT}/commit`) && method === "POST" ? json({ recipeId: PUBLIC_ID, slug: "pasta-di-prova", outcome: "created" }) : undefined,
    );
    await screen.findByRole("heading", { level: 1, name: "Controlla e salva" }, { timeout: 5000 });
    expect(screen.queryByRole("link", { name: "Salta, passa alla prossima" })).toBeNull();
  });

  it("«Salva per dopo» is what one finds coming back, and does not count as a change", async () => {
    const calls = renderAt(`/importazioni/${DRAFT}`, (url, method) =>
      url.endsWith(`/recipe-drafts/${DRAFT}`) && method === "PATCH"
        ? json({ ...draft, version: 1, recipe: (calls.findLast((c) => c.method === "PATCH")!.body as { recipe: RecipeInput }).recipe })
        : url.endsWith(`/recipe-drafts/${DRAFT}`) && calls.some((c) => c.method === "PATCH")
          ? json({ ...draft, version: 1, recipe: { ...(draft.recipe as RecipeInput), title: "Pasta di prova bis" } })
          : url.endsWith("/commit")
            ? json({ recipeId: PUBLIC_ID, slug: "pasta-di-prova", outcome: "created" })
            : undefined,
    );
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    await screen.findByRole("heading", { level: 1, name: "Controlla e salva" }, { timeout: 5000 });
    expect(screen.getByText("Correggi quello che non va, poi salvala: nel catalogo la leggono tutti.")).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Titolo"), " bis");
    await userEvent.click(screen.getByRole("button", { name: "Salva per dopo" }));
    await screen.findByText(/Bozza salvata/);
    // Said only while it is true: gone with a new change, back when that is undone.
    await userEvent.type(screen.getByLabelText("Titolo"), "!");
    expect(screen.queryByText(/Bozza salvata/)).toBeNull();
    await userEvent.type(screen.getByLabelText("Titolo"), "{Backspace}");
    expect(screen.getByText(/Bozza salvata/)).toBeInTheDocument();
    // Away and back, without a question.
    await userEvent.click(screen.getByRole("link", { name: "Torna all'importazione" }));
    await userEvent.click(await screen.findByRole("link", { name: "Controlla e salva: Pasta di prova" }, { timeout: 5000 }));
    expect(confirm).not.toHaveBeenCalled();
    expect(await screen.findByLabelText("Titolo")).toHaveValue("Pasta di prova bis");
    await userEvent.click(screen.getByRole("button", { name: "Salva nel catalogo" }));
    await vi.waitFor(() => expect(calls.find((c) => c.url.endsWith("/commit"))?.body).toMatchObject({ expectedVersion: 1 }));
  });

  it("each button goes to the first field to fix; a note about more fields is said once", async () => {
    const both = "Riordinati da un modello AI: controllali con il video.";
    const recipe = { ...(draft.recipe as RecipeInput), ingredients: [], times: { ...(draft.recipe as RecipeInput).times, prepMinutes: 30, cookMinutes: null, totalMinutes: 10 } };
    const notes = [
      { field: "ingredients", level: "warning", message: both },
      { field: "steps", level: "warning", message: both },
      { field: "times", level: "warning", message: "Il tempo totale è più corto di una delle fasi: controllalo." },
      { field: "categories", level: "warning", message: "Sceglila tu." },
    ] satisfies RecipeDraft["notes"];
    renderAt(`/importazioni/${DRAFT}`, (url, method) => (url.endsWith(`/recipe-drafts/${DRAFT}`) && method === "GET" ? json({ ...draft, notes, recipe: { ...recipe, categories: [] } }) : undefined));
    const box = await screen.findByRole("region", { name: "Da controllare (4)" }, { timeout: 5000 });
    expect(screen.getAllByText(both)).toHaveLength(1);
    const go = (name: string) => userEvent.click(within(box).getByRole("button", { name }));
    await go("Ingredienti");
    expect(formRows("Ingredienti")[0]).toHaveFocus();
    await go("Procedimento");
    expect(formRows("Procedimento")[0]).toHaveFocus();
    await go("Tempi");
    expect(screen.getByLabelText("In tutto")).toHaveFocus();
    await go("Che piatto è");
    expect(screen.getByRole("button", { name: "Antipasti" })).toHaveFocus();
  });

  it("«Da controllare (N)» goes down as things are dealt with", async () => {
    renderAt(`/importazioni/${DRAFT}`);
    const card = (await screen.findByRole("heading", { name: "Da controllare (1)" }, { timeout: 5000 })).closest("section")!;
    expect(card).toHaveAttribute("data-pending");
    await userEvent.type(screen.getByLabelText("Dosi a parole"), " grande");
    expect(await screen.findByRole("heading", { name: "Niente di urgente da controllare" })).toBeInTheDocument();
    // Nothing to warn about: no amber border either.
    expect(card).not.toHaveAttribute("data-pending");
  });

  it("links the public copy when someone saved the same page first", async () => {
    renderAt(`/importazioni/${DRAFT}`, (url, method) => (url.endsWith("/commit") && method === "POST" ? duplicate() : undefined));
    await userEvent.click(await screen.findByRole("button", { name: "Salva nel catalogo" }));
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByRole("link", { name: "apri la ricetta" })).toHaveAttribute("href", `/ricette/${PUBLIC_ID}`);
    expect(screen.getByText(/Qualcuno l'ha importata prima di te/)).toBeInTheDocument();
  });
});

describe("«Non la voglio» (docs/algoritmi/import.md §4.3)", () => {
  const OTHER = "99999999-9999-4999-8999-999999999999";
  const THIRD = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const inDays = (n: number) => new Date(Date.now() + n * 24 * 60 * 60_000).toISOString().slice(0, 10);
  const UNTIL = inDays(6);
  const UNTIL_LABEL = new Date(`${UNTIL}T12:00:00`).toLocaleDateString("it-IT", { day: "numeric", month: "long" });
  /** A small server: three drafts to check, each discarded and put back with its version. */
  function server(ids = [DRAFT, OTHER, THIRD]) {
    const titles: Record<string, string> = { [DRAFT]: "Pasta di prova", [OTHER]: "Pasta dopo", [THIRD]: "Torta" };
    const drafts = new Map(ids.map((id) => [id, { status: "ready" as RecipeDraft["status"], version: 0, title: titles[id]!, until: UNTIL, item: {} as Partial<ImportItem> }]));
    const view = (id: string): RecipeDraft => {
      const d = drafts.get(id)!;
      return { ...draft, id, status: d.status, version: d.version, restorableUntil: d.status === "discarded" ? d.until : null, recipe: { ...(draft.recipe as RecipeInput), title: d.title } };
    };
    const items = () =>
      ids.map((id, position) => {
        const d = drafts.get(id)!;
        return item({
          id: `item-${id}`,
          position,
          title: d.title,
          draftId: id,
          draftVersion: d.version,
          ...(d.status === "ready" ? { status: "ready" as const, ...d.item } : { status: "cancelled" as const, errorCode: "DISCARDED" as const, restorableUntil: d.until }),
        });
      });
    const decide = (id: string, action: string) => {
      const d = drafts.get(id)!;
      d.status = action === "discard" ? "discarded" : "ready";
      d.version++;
    };
    const handler = (url: string, method: string): Response | undefined => {
      const one = /recipe-drafts\/([0-9a-f-]+)(?:\/(discard|restore))?$/.exec(url);
      if (one) {
        if (one[2] && method === "POST") decide(one[1]!, one[2]);
        return json(view(one[1]!));
      }
      const all = /recipe-imports\/[0-9a-f-]+(?:\/(discard|restore))?$/.exec(url);
      if (!all) return undefined;
      if (all[1]) for (const [id, d] of drafts) if (d.status === (all[1] === "discard" ? "ready" : "discarded")) decide(id, all[1]);
      return json({ ...batch, items: items() });
    };
    return { drafts, handler };
  }
  const titleField = () => screen.findByRole("textbox", { name: "Titolo" }, { timeout: 5000 });

  it("discards without asking and opens the next one, with «Annulla» there", async () => {
    const { handler } = server();
    const confirm = vi.fn(() => true);
    const calls = renderAt(`/importazioni/${DRAFT}`, handler);
    vi.stubGlobal("confirm", confirm);
    await titleField();
    await userEvent.click(screen.getByRole("button", { name: "Non la voglio" }));
    const outcome = await screen.findByText("Scartata: «Pasta di prova».");
    expect(confirm).not.toHaveBeenCalled();
    // Nothing changed in the form: nothing sent but the version.
    expect(calls.find((c) => c.url.endsWith("/discard"))!.body).toEqual({ expectedVersion: 0 });
    expect(await titleField()).toHaveValue("Pasta dopo");
    await waitFor(() => expect(outcome.parentElement).toHaveFocus());
    // The one discarded is no longer among those left.
    expect(screen.getByRole("heading", { name: "Ne resta un'altra da controllare" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /^Annulla/ }));
    const back = await screen.findByText("Rimessa tra quelle da controllare: «Pasta di prova».");
    expect(calls.find((c) => c.url.endsWith("/restore"))!.body).toEqual({ expectedVersion: 1 });
    expect(back.parentElement).toHaveFocus();
    expect(screen.getByRole("link", { name: "Aprila: Pasta di prova" })).toHaveAttribute("href", `/importazioni/${DRAFT}`);
    expect(screen.getByRole("heading", { name: "Ne restano altre 2 da controllare" })).toBeInTheDocument();
    // The page under one's hands is still the next one.
    expect(screen.getByRole("textbox", { name: "Titolo" })).toHaveValue("Pasta dopo");
  });

  it("keeps the changes not saved in the draft; the last one leads back to the import", async () => {
    const { handler } = server([DRAFT]);
    const calls = renderAt(`/importazioni/${DRAFT}`, handler);
    await userEvent.type(await titleField(), " bis");
    await userEvent.click(screen.getByRole("button", { name: "Non la voglio" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Boh, importa ricette" })).toBeInTheDocument();
    expect(await screen.findByText("Scartata: «Pasta di prova bis».")).toBeInTheDocument();
    expect(calls.find((c) => c.url.endsWith("/discard"))!.body).toMatchObject({ expectedVersion: 0, recipe: { title: "Pasta di prova bis" } });
    // Said once: no report repeating it under the notice.
    expect(screen.queryByRole("region", { name: "La tua importazione" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /^Annulla/ }));
    expect(await screen.findByText("Rimessa tra quelle da controllare: «Pasta di prova bis».")).toBeInTheDocument();
    const list = await screen.findByRole("region", { name: /^Da controllare/ });
    expect(within(list).getByRole("link", { name: "Controlla e salva: Pasta di prova" })).toBeInTheDocument();
  });

  it("with changes not saved it leaves without the question of who leaves; the next page asks again", async () => {
    const { handler } = server();
    let refuse = true;
    renderAt(`/importazioni/${DRAFT}`, (url, method) => {
      if (!url.endsWith("/discard") || !refuse) return handler(url, method);
      refuse = false;
      return json({ error: { code: "VERSION_CONFLICT", message: "x", fieldErrors: {}, retryable: false, requestId: "r" } }, 409);
    });
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    await userEvent.type(await titleField(), " bis");
    // Not discarded: what is written is still to be kept.
    await userEvent.click(screen.getByRole("button", { name: "Non la voglio" }));
    await screen.findByRole("alert");
    await userEvent.click(screen.getByRole("link", { name: "Salta, passa alla prossima" }));
    expect(confirm).toHaveBeenCalledOnce();
    expect(screen.getByRole("textbox", { name: "Titolo" })).toHaveValue("Pasta di prova bis");
    confirm.mockClear();

    await userEvent.click(screen.getByRole("button", { name: "Non la voglio" }));
    expect(await screen.findByText("Scartata: «Pasta di prova bis».")).toBeInTheDocument();
    expect(await titleField()).toHaveValue("Pasta dopo");
    expect(confirm).not.toHaveBeenCalled();

    // The next one has a question of its own, asked once, also from the notice.
    await userEvent.type(await titleField(), " bis");
    await userEvent.click(screen.getByRole("button", { name: /^Annulla/ }));
    await userEvent.click(await screen.findByRole("link", { name: "Aprila: Pasta di prova bis" }));
    expect(confirm).toHaveBeenCalledOnce();
    expect(screen.getByRole("textbox", { name: "Titolo" })).toHaveValue("Pasta dopo bis");
  });

  it("asks only when the changes cannot be kept, and says why a discard did not go through", async () => {
    const { handler } = server([DRAFT]);
    const error = (status: number, code: string, message: string) => json({ error: { code, message, fieldErrors: {}, retryable: false, requestId: "r" } }, status);
    let answer: Response | null = error(422, "VALIDATION_FAILED", "Controlla i campi.");
    const calls = renderAt(`/importazioni/${DRAFT}`, (url, method) => {
      if (!url.endsWith("/discard") || !answer) return handler(url, method);
      const a = answer;
      answer = null;
      return a;
    });
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    await userEvent.type(await titleField(), " bis");
    await userEvent.click(screen.getByRole("button", { name: "Non la voglio" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Controlla i campi.");
    expect(confirm).toHaveBeenCalledOnce();
    answer = error(409, "VERSION_CONFLICT", "x");
    await userEvent.click(screen.getByRole("button", { name: "Non la voglio" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/modificata, salvata o scartata in un'altra scheda/));
    expect(screen.getByRole("textbox", { name: "Titolo" })).toHaveValue("Pasta di prova bis");
    answer = error(422, "VALIDATION_FAILED", "Controlla i campi.");
    confirm.mockReturnValue(true);
    await userEvent.click(screen.getByRole("button", { name: "Non la voglio" }));
    expect(await screen.findByText(/^Scartata:/)).toBeInTheDocument();
    expect(calls.filter((c) => c.url.endsWith("/discard")).at(-1)!.body).toEqual({ expectedVersion: 0 });
  });

  it("opened again, a discarded draft says so and can be put back", async () => {
    const { drafts, handler } = server([DRAFT]);
    Object.assign(drafts.get(DRAFT)!, { status: "discarded", version: 1 });
    const calls = renderAt(`/importazioni/${DRAFT}`, handler);
    expect(await screen.findByText(new RegExp(`Questa bozza l'hai scartata. La teniamo fino al ${UNTIL_LABEL}, poi si cancella`))).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Rimettila" }));
    await titleField();
    await waitFor(() => expect(screen.getByText("Rimessa tra quelle da controllare.").parentElement).toHaveFocus());
    // The form works on the version the draft has now.
    await userEvent.click(screen.getByRole("button", { name: "Non la voglio" }));
    await waitFor(() => expect(calls.find((c) => c.url.endsWith("/discard"))?.body).toEqual({ expectedVersion: 2 }));
  });

  it("«Annulla» on a page saved meanwhile says it is in the catalog, not among those to check", async () => {
    const { drafts, handler } = server();
    drafts.get(DRAFT)!.item = { status: "duplicate", errorCode: "DUPLICATE_RECIPE", recipeId: OTHER };
    renderAt(`/importazioni/${DRAFT}`, handler);
    await titleField();
    await userEvent.click(screen.getByRole("button", { name: "Non la voglio" }));
    await userEvent.click(await screen.findByRole("button", { name: /^Annulla/ }));
    // The focus lands a frame after the notice.
    await waitFor(() => expect(screen.getByText("È già nel catalogo: «Pasta di prova».").parentElement).toHaveFocus());
    expect(screen.getByRole("link", { name: "Apri la ricetta: Pasta di prova" })).toHaveAttribute("href", `/ricette/${OTHER}`);
    expect(screen.queryByText(/Rimessa tra quelle/)).toBeNull();
  });

  it("says the same from the discarded draft's own page, for a recipe of yours", async () => {
    const { drafts, handler } = server([DRAFT]);
    Object.assign(drafts.get(DRAFT)!, { status: "discarded", version: 1, item: { status: "duplicate", errorCode: "ALREADY_IMPORTED", recipeId: OTHER } });
    renderAt(`/importazioni/${DRAFT}`, handler);
    await userEvent.click(await screen.findByRole("button", { name: "Rimettila" }));
    expect(await screen.findByText("È già tra le tue ricette: «Pasta di prova».")).toBeInTheDocument();
    expect(screen.queryByText(/Rimessa tra quelle/)).toBeNull();
  });

  it("sends the form after «Salva per dopo», even when it is back as it was opened", async () => {
    const { drafts, handler } = server([DRAFT]);
    const calls = renderAt(`/importazioni/${DRAFT}`, (url, method) => {
      if (method === "PATCH") drafts.get(DRAFT)!.version++;
      return handler(url, method);
    });
    await userEvent.type(await titleField(), " bis");
    await userEvent.click(screen.getByRole("button", { name: "Salva per dopo" }));
    await screen.findByText(/^Bozza salvata/);
    await userEvent.type(await titleField(), "{Backspace}{Backspace}{Backspace}{Backspace}");
    expect(await titleField()).toHaveValue("Pasta di prova");
    await userEvent.click(screen.getByRole("button", { name: "Non la voglio" }));
    await waitFor(() => expect(calls.find((c) => c.url.endsWith("/discard"))?.body).toMatchObject({ expectedVersion: 1, recipe: { title: "Pasta di prova" } }));
  });

  it("promises no day once the last sure one is past", async () => {
    const { drafts, handler } = server([DRAFT]);
    Object.assign(drafts.get(DRAFT)!, { status: "discarded", version: 1, until: inDays(-2) });
    renderAt(`/importa?lotto=${BATCH}`, handler);
    const row = within(await screen.findByRole("region", { name: "La tua importazione" })).getByRole("listitem");
    expect(row).toHaveTextContent("Scartata · puoi ancora rimetterla");
    expect(row).not.toHaveTextContent("fino al");
  });

  it("discards a row from the list, where it stays with «Rimettila» and the focus", async () => {
    const { handler } = server();
    const calls = renderAt(`/importa?lotto=${BATCH}`, handler);
    const list = await screen.findByRole("region", { name: /^Da controllare/ });
    const row = within(list).getAllByRole("listitem")[1]!;
    await userEvent.click(within(row).getByRole("button", { name: "Non la voglio: Pasta dopo" }));
    expect(await within(row).findByRole("button", { name: "Rimettila: Pasta dopo" })).toBeInTheDocument();
    expect(row).toHaveTextContent(`Scartata · puoi rimetterla fino al ${UNTIL_LABEL}`);
    expect(calls.find((c) => c.url.endsWith(`/recipe-drafts/${OTHER}/discard`))!.body).toEqual({ expectedVersion: 0 });
    expect(row.contains(document.activeElement)).toBe(true);
    expect(within(row).queryByRole("link", { name: /Controlla/ })).toBeNull();
    // The server no longer lists it: it stays in its place, and is not counted.
    await waitFor(() => expect(within(list).getByRole("heading", { level: 2 })).toHaveTextContent("Da controllare 2"));
    expect(within(list).getAllByRole("listitem")[1]).toBe(row);
    const report = screen.getByRole("region", { name: "La tua importazione" });
    expect(report).toHaveTextContent("3 link: 2 pronte, 1 scartata");
    expect(within(report).queryByRole("listitem")).toBeNull();
    await userEvent.click(within(row).getByRole("button", { name: "Rimettila: Pasta dopo" }));
    expect(await within(row).findByRole("button", { name: "Non la voglio: Pasta dopo" })).toBeInTheDocument();
    expect(calls.find((c) => c.url.endsWith(`/recipe-drafts/${OTHER}/restore`))!.body).toEqual({ expectedVersion: 1 });
  });

  it("leaves the undo in the address: a reload still offers «Rimettila»", async () => {
    const { handler } = server([DRAFT]);
    const { router } = renderPage("/importa", handler);
    await userEvent.click(await screen.findByRole("button", { name: "Non la voglio: Pasta di prova" }));
    await screen.findByRole("button", { name: "Rimettila: Pasta di prova" });
    expect(router.state.location.search).toBe(`?lotto=${BATCH}`);
    // Quietly: the row says it already.
    expect(screen.queryByRole("region", { name: "La tua importazione" })).toBeNull();
    cleanup();
    renderAt(`/importa?lotto=${BATCH}`, handler);
    const report = await screen.findByRole("region", { name: "La tua importazione" });
    await userEvent.click(within(report).getByRole("button", { name: "Rimettila: Pasta di prova" }));
    expect(await screen.findByRole("link", { name: "Controlla e salva: Pasta di prova" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "La tua importazione" })).toBeNull();
    await waitFor(() => expect(screen.getByRole("heading", { name: /^Da controllare/ })).toHaveFocus());
  });

  it("«Rimettila» in the list on a page saved meanwhile says so, with the way to it and the focus", async () => {
    const { drafts, handler } = server([DRAFT]);
    renderAt("/importa", handler);
    const list = await screen.findByRole("region", { name: /^Da controllare/ });
    const row = within(list).getByRole("listitem");
    await userEvent.click(within(row).getByRole("button", { name: "Non la voglio: Pasta di prova" }));
    drafts.get(DRAFT)!.item = { status: "duplicate", errorCode: "ALREADY_IMPORTED", recipeId: OTHER };
    await userEvent.click(await within(row).findByRole("button", { name: "Rimettila: Pasta di prova" }));
    expect(await within(row).findByRole("link", { name: "Apri la ricetta: Pasta di prova" })).toHaveAttribute("href", `/ricette/${OTHER}`);
    expect(row).toHaveTextContent("È già tra le tue ricette, uguale");
    await waitFor(() => expect(row.contains(document.activeElement)).toBe(true));
    // Nothing to check any more.
    expect(within(list).getByRole("heading", { level: 2 })).toHaveTextContent(/^Da controllare$/);
  });

  it("the same from the report: it does not say that the recipe is back", async () => {
    const { drafts, handler } = server([DRAFT]);
    Object.assign(drafts.get(DRAFT)!, { status: "discarded", version: 1, item: { status: "duplicate", errorCode: "DUPLICATE_RECIPE", recipeId: OTHER } });
    renderAt(`/importa?lotto=${BATCH}`, handler);
    const report = await screen.findByRole("region", { name: "La tua importazione" });
    const row = within(report).getByRole("listitem");
    await userEvent.click(within(row).getByRole("button", { name: "Rimettila: Pasta di prova" }));
    expect(await within(row).findByRole("link", { name: "Apri la ricetta: Pasta di prova" })).toHaveAttribute("href", `/ricette/${OTHER}`);
    expect(row).toHaveTextContent("Già nel catalogo · qualcuno l'ha importata prima di te");
    await waitFor(() => expect(row.contains(document.activeElement)).toBe(true));
    expect(screen.queryByText(/Rimessa tra quelle/)).toBeNull();
  });

  it("«Rimettila» on a page imported again later says that the newer one counts", async () => {
    const { handler } = server([DRAFT]);
    let again = false;
    renderAt("/importa", (url, method) => {
      if (url.endsWith("/restore")) again = true;
      return again && url.endsWith(`/recipe-imports/${BATCH}`) ? json({ ...batch, items: [] }) : handler(url, method);
    });
    await userEvent.click(await screen.findByRole("button", { name: "Non la voglio: Pasta di prova" }));
    await userEvent.click(await screen.findByRole("button", { name: "Rimettila: Pasta di prova" }));
    expect(await screen.findByText("L'hai importata di nuovo dopo, e vale quella: Pasta di prova.")).toHaveAttribute("role", "status");
    await waitFor(() => expect(screen.getByLabelText("Il link della ricetta")).toHaveFocus());
    expect(screen.queryByRole("button", { name: "Rimettila: Pasta di prova" })).toBeNull();
  });

  it("discards all those left after asking, and undoes them together", async () => {
    const { handler } = server();
    const calls = renderAt(`/importa?lotto=${BATCH}`, handler);
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    const panel = await screen.findByRole("region", { name: "La tua importazione" });
    const all = within(panel).getByRole("button", { name: "Scarta le 3 da controllare" });
    await userEvent.click(all);
    expect(calls.some((c) => c.url.endsWith("/discard"))).toBe(false);
    confirm.mockReturnValue(true);
    await userEvent.click(all);
    const outcome = await within(panel).findByText("Scartate 3 ricette.");
    expect(calls.find((c) => c.url.endsWith(`/recipe-imports/${BATCH}/discard`))!.body).toEqual({ drafts: [DRAFT, OTHER, THIRD].map((id) => ({ id, expectedVersion: 0 })) });
    await waitFor(() => expect(outcome.parentElement).toHaveFocus());
    expect(within(panel).queryByRole("button", { name: /^Scarta le/ })).toBeNull();
    await userEvent.click(within(panel).getByRole("button", { name: /^Annulla/ }));
    expect(await within(panel).findByText("Rimesse 3 ricette tra quelle da controllare.")).toBeInTheDocument();
    expect(calls.find((c) => c.url.endsWith("/restore"))!.body).toEqual({ drafts: [DRAFT, OTHER, THIRD].map((id) => ({ id, expectedVersion: 1 })) });
    await waitFor(() => expect(screen.getAllByRole("link", { name: /^Controlla e salva/ })).toHaveLength(3));
  });

  it("says so when none could be discarded because all had changed meanwhile", async () => {
    const { handler } = server();
    // The API skips the drafts changed elsewhere and answers with the import as it is.
    renderAt(`/importa?lotto=${BATCH}`, (url, method) => (url.endsWith(`/recipe-imports/${BATCH}/discard`) ? handler(url.replace(/\/discard$/, ""), "GET") : handler(url, method)));
    vi.stubGlobal("confirm", () => true);
    const panel = await screen.findByRole("region", { name: "La tua importazione" });
    await userEvent.click(within(panel).getByRole("button", { name: "Scarta le 3 da controllare" }));
    expect(await within(panel).findByRole("alert")).toHaveTextContent("Nel frattempo sono cambiate tutte");
    expect(within(panel).queryByText(/^Scartate/)).toBeNull();
    await waitFor(() => expect(screen.getAllByRole("link", { name: /^Controlla e salva/ })).toHaveLength(3));
  });
});

describe("/importazioni/:draftId for a TikTok video", () => {
  it("links the video, shows the caption and credits the author, with no copied media", async () => {
    renderAt(`/importazioni/${VIDEO_DRAFT}`);
    // The review page is a lazy chunk: under a loaded machine its first render takes more than 1 s.
    expect(await screen.findByRole("heading", { level: 1, name: "Controlla e salva" }, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Da TikTok\u00a0· @cuoca.finta" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Guarda il video originale" })).toHaveAttribute("href", videoDraft.video!.url);
    expect(screen.getByText("Didascalia del video")).toBeInTheDocument();
    expect(screen.getByText(/ricetta nel video!/)).toBeInTheDocument();
    expect(screen.getByText(/il video resta sulla piattaforma/)).toBeInTheDocument();
    expect(document.querySelector("video, iframe")).toBeNull();
    // The voice feature is off on this server: nothing about it shows.
    expect(screen.queryByText("La ricetta è detta nel video?")).toBeNull();
  });

  it("shows the whole caption open and copies it into ingredients or steps with one tap", async () => {
    // A synthetic English caption the reading did not place: the form starts empty.
    const caption = "Easy garlic pasta 🍝 Ingredients 🛒 2 tbsp olive oil • 200g spaghetti Directions 👩‍🍳 Boil the pasta. Toss with the oil. #pasta #fyp";
    const empty = { ...(videoDraft.recipe as RecipeInput), ingredients: [], steps: [] };
    const unread: RecipeDraft = { ...videoDraft, recipe: empty, video: { ...videoDraft.video!, caption } };
    renderAt(`/importazioni/${VIDEO_DRAFT}`, (url, method) => (url.endsWith(`/recipe-drafts/${VIDEO_DRAFT}`) && method === "GET" ? json(unread) : undefined));
    expect(await screen.findByRole("heading", { level: 1, name: "Controlla e salva" }, { timeout: 5000 })).toBeInTheDocument();
    const box = screen.getByRole("region", { name: "Didascalia del video" });
    expect(within(box).getByText(caption)).toBeInTheDocument();
    // One row to open: no second one inside.
    await userEvent.click(screen.getByRole("heading", { name: /Da TikTok/ }));
    expect(box.closest("details")).toHaveAttribute("open");

    expect(formRowTexts("Procedimento")).toEqual([""]);
    await userEvent.click(screen.getByRole("button", { name: "Copia nei passaggi" }));
    // The caption has its own headings: only the part under «Directions» goes into the steps.
    expect(formRowTexts("Procedimento")).toEqual(["Boil the pasta. Toss with the oil.", ""]);
    expect(screen.getByText(/Una riga aggiunta in fondo ai passaggi/)).toBeInTheDocument();

    // Once is enough: a second tap would add nothing new.
    expect(screen.getByRole("button", { name: "Copia nei passaggi" })).toBeDisabled();

    await userEvent.click(screen.getByRole("button", { name: "Copia negli ingredienti" }));
    // Only the part under «Ingredients», with the English units made the app's, as in the reading.
    expect(formRowTexts("Ingredienti")).toEqual(["2 cucchiai di olive oil", "200g spaghetti", ""]);
    expect(screen.getByText(/2 righe aggiunte in fondo agli ingredienti/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copia negli ingredienti" })).toBeDisabled();
  });

  it("copies every line of a caption without headings, and none the form already has", async () => {
    const caption = "Garlic pasta for 2\n200g spaghetti\n3 cloves garlic\nBoil the pasta, then toss with the garlic.";
    const recipe = { ...(videoDraft.recipe as RecipeInput), ingredients: [], steps: [] };
    const draft: RecipeDraft = { ...videoDraft, recipe, video: { ...videoDraft.video!, caption } };
    renderAt(`/importazioni/${VIDEO_DRAFT}`, (url, method) => (url.endsWith(`/recipe-drafts/${VIDEO_DRAFT}`) && method === "GET" ? json(draft) : undefined));
    expect(await screen.findByRole("heading", { level: 1, name: "Controlla e salva" }, { timeout: 5000 })).toBeInTheDocument();
    await userEvent.type(formRows("Ingredienti")[0]!, "200 g spaghetti");

    await userEvent.click(screen.getByRole("button", { name: "Copia negli ingredienti" }));
    // «200g spaghetti» is already there as «200 g spaghetti»: it is not added twice.
    expect(formRowTexts("Ingredienti")).toEqual(["200 g spaghetti", "Garlic pasta for 2", "3 spicchi di garlic", "Boil the pasta, then toss with the garlic.", ""]);
    expect(screen.getByText(/3 righe aggiunte in fondo agli ingredienti/)).toBeInTheDocument();

    await userEvent.type(formRows("Procedimento")[0]!, "Garlic pasta for 2{enter}200g spaghetti{enter}3 cloves garlic{enter}Boil the pasta, then toss with the garlic.");
    await userEvent.click(screen.getByRole("button", { name: "Copia nei passaggi" }));
    expect(screen.getByText("Niente da aggiungere ai passaggi: le righe della didascalia ci sono già.")).toBeInTheDocument();
  });

  it("offers no copy when the caption is only hashtags", async () => {
    const tags: RecipeDraft = { ...videoDraft, video: { ...videoDraft.video!, caption: "#pasta #fyp #food" } };
    renderAt(`/importazioni/${VIDEO_DRAFT}`, (url, method) => (url.endsWith(`/recipe-drafts/${VIDEO_DRAFT}`) && method === "GET" ? json(tags) : undefined));
    expect(await screen.findByText("#pasta #fyp #food", {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Copia nei passaggi" })).toBeNull();
  });
});

describe("/importazioni/:draftId: the voice of a TikTok video", () => {
  const LIMITS = { maxBytes: 100 * 1024 * 1024, maxSeconds: 180 };
  const transcript = (over: Partial<NonNullable<RecipeDraft["transcript"]>>): NonNullable<RecipeDraft["transcript"]> => ({
    status: "queued",
    videoSeconds: 42,
    preview: null,
    text: null,
    message: null,
    filled: [],
    missing: [],
    conflicts: [],
    needsCheck: false,
    ...over,
  });
  const canUpload: RecipeDraft = { ...videoDraft, videoUpload: { allowed: true, needsKey: false, reason: null, uploadsLeftToday: 10, ...LIMITS } };
  const listening: RecipeDraft = { ...canUpload, transcript: transcript({ status: "queued" }), videoUpload: { ...canUpload.videoUpload!, allowed: false, reason: "Stiamo già ascoltando un video." } };
  const ready: RecipeDraft = { ...listening, transcript: transcript({ status: "ready", preview: "Ciao a tutti, oggi pasta al limone. Vi servono 320 g di spaghetti…" }) };
  const applied: RecipeDraft = {
    ...ready,
    version: 1,
    recipe: { ...(videoDraft.recipe as RecipeInput), ingredients: [{ ...(videoDraft.recipe as RecipeInput).ingredients[0]!, rawText: "320 g di spaghetti", name: "spaghetti", quantityMin: "320", quantityMax: "320" }] },
    transcript: transcript({
      status: "applied",
      text: "Ciao a tutti, oggi pasta al limone. Vi servono 320 g di spaghetti e 2 limoni.",
      filled: ["ingredients"],
      missing: ["2 limoni"],
      needsCheck: true,
    }),
  };

  const at = (d: RecipeDraft) => (url: string, method: string) => (url.endsWith(`/recipe-drafts/${VIDEO_DRAFT}`) && method === "GET" ? json(d) : undefined);

  afterEach(() => upload.fn.mockReset());

  it("offers adding the saved video, with the limits and what is deleted when", async () => {
    let current = canUpload;
    upload.fn.mockImplementation(async (_path: string, _file: File, onProgress: (n: number) => void) => {
      onProgress(0.5);
      current = listening;
      return listening;
    });
    renderAt(`/importazioni/${VIDEO_DRAFT}`, (url, method) => at(current)(url, method));
    expect(await screen.findByRole("heading", { name: "La ricetta è detta nel video?" }, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByText(/Al massimo 3 minuti e 100 MB/)).toBeInTheDocument();
    expect(screen.getByText(/Il video si cancella appena ne abbiamo tolto l'audio/)).toBeInTheDocument();
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    await userEvent.upload(input, new File([new Uint8Array(64)], "ricetta.mp4", { type: "video/mp4" }));
    expect(await screen.findByRole("heading", { name: "Sto ascoltando il video…" })).toBeInTheDocument();
    expect(upload.fn).toHaveBeenCalledWith(`/recipe-drafts/${VIDEO_DRAFT}/video`, expect.any(File), expect.any(Function));
    expect(screen.queryByRole("button", { name: "Aggiungi il video" })).toBeNull();
  });

  it("refuses a file over 100 MB before sending it", async () => {
    renderAt(`/importazioni/${VIDEO_DRAFT}`, at(canUpload));
    await screen.findByRole("heading", { name: "La ricetta è detta nel video?" }, { timeout: 5000 });
    const big = new File([new Uint8Array(8)], "lungo.mp4", { type: "video/mp4" });
    Object.defineProperty(big, "size", { value: LIMITS.maxBytes + 1 });
    await userEvent.upload(document.querySelector<HTMLInputElement>('input[type="file"]')!, big);
    expect(await screen.findByRole("alert")).toHaveTextContent(/più grande di 100 MB/);
    expect(upload.fn).not.toHaveBeenCalled();
  });

  it("says why no video can be added, without the button", async () => {
    const used: RecipeDraft = { ...canUpload, videoUpload: { ...canUpload.videoUpload!, allowed: false, uploadsLeftToday: 0, reason: "Oggi hai già aggiunto 10 video: riprova domani." } };
    renderAt(`/importazioni/${VIDEO_DRAFT}`, at(used));
    expect(await screen.findByText(/Oggi hai già aggiunto 10 video/, {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Aggiungi il video" })).toBeNull();
  });

  it("asks «È questo video?» and merges what was heard into the form as it is now", async () => {
    let current = ready;
    const calls = renderAt(`/importazioni/${VIDEO_DRAFT}`, (url, method) => {
      if (url.endsWith("/transcript") && method === "POST") {
        current = applied;
        return json(applied);
      }
      if (url.endsWith("/commit") && method === "POST") return json({ recipeId: PUBLIC_ID, slug: "pasta-al-limone", status: "imported" });
      return at(current)(url, method);
    });
    const question = await screen.findByRole("heading", { name: "È questo video?" }, { timeout: 5000 });
    // It waits for an answer: its row is open, and stays so to say what was done.
    expect(question.closest("details")).toHaveAttribute("open");
    expect(screen.getByText(/Vi servono 320 g di spaghetti/)).toBeInTheDocument();
    const title = screen.getByLabelText("Titolo");
    await userEvent.clear(title);
    await userEvent.type(title, "Pasta al limone di prova");
    await userEvent.click(screen.getByRole("button", { name: "Sì, usa le parole del video" }));

    expect((await screen.findByRole("heading", { name: "Parole del video usate" })).closest("details")).toHaveAttribute("open");
    const sent = calls.find((c) => c.url.endsWith("/transcript"))!;
    expect(sent.body).toMatchObject({ expectedVersion: 0, decision: "confirm", recipe: { title: "Pasta al limone di prova" } });
    expect(screen.getByText(/Dal video: ingredienti/)).toBeInTheDocument();
    expect(formRowTexts("Ingredienti")).toEqual(["320 g di spaghetti", ""]);

    // «Forse manca»: one tap adds the line the caption did not have.
    await userEvent.click(screen.getByRole("button", { name: "Aggiungi 2 limoni" }));
    expect(formRowTexts("Ingredienti")).toEqual(["320 g di spaghetti", "2 limoni", ""]);

    // Numbers heard are confirmed by a person, never by themselves.
    const check = screen.getByRole("checkbox", { name: "Ho controllato dosi e tempi sentiti nel video" });
    expect(check).not.toBeChecked();
    await userEvent.click(check);
    await userEvent.click(screen.getByRole("button", { name: "Salva nel catalogo" }));
    await vi.waitFor(() => expect(calls.some((c) => c.url.endsWith("/commit"))).toBe(true));
    const commit = calls.find((c) => c.url.endsWith("/commit"))!;
    expect(commit.body).toMatchObject({ expectedVersion: 1, heardChecked: true });
  });

  it("«No, non è questo» keeps the caption and offers another video", async () => {
    let current = ready;
    const rejected: RecipeDraft = { ...ready, transcript: transcript({ status: "rejected" }), videoUpload: canUpload.videoUpload };
    const calls = renderAt(`/importazioni/${VIDEO_DRAFT}`, (url, method) => {
      if (url.endsWith("/transcript") && method === "POST") {
        current = rejected;
        return json(rejected);
      }
      return at(current)(url, method);
    });
    await userEvent.click(await screen.findByRole("button", { name: "No, non è questo" }, { timeout: 5000 }));
    expect(await screen.findByText(/Non abbiamo usato le parole di quel video/)).toBeInTheDocument();
    expect(calls.find((c) => c.url.endsWith("/transcript"))!.body).toEqual({ expectedVersion: 0, decision: "reject" });
    expect(screen.getByRole("button", { name: "Aggiungi il video" })).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: /Ho controllato/ })).toBeNull();
  });
});

describe("/ricette/nuova: «Privata» on/off", () => {
  async function fill() {
    await userEvent.type(await screen.findByLabelText("Titolo"), "Torta di tutti");
    await userEvent.type(formRows("Ingredienti")[0]!, "2 uova");
  }

  it("starts private and sends the choice with the recipe", async () => {
    const calls = renderAt("/ricette/nuova", (url, method) =>
      url.endsWith("/sessions/guest") ? json(ACCOUNT_ME) : url.endsWith("/recipes") && method === "POST" ? duplicate() : undefined,
    );
    await fill();
    const toggle = screen.getByRole("switch", { name: "Privata" });
    expect(toggle).toBeChecked();
    await userEvent.click(toggle);
    expect(toggle).not.toBeChecked();
    expect(screen.getByText(/la leggono tutti/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Salva ricetta" }));
    // Same public title: the page shows the existing one.
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByRole("link", { name: "apri la ricetta" })).toHaveAttribute("href", `/ricette/${PUBLIC_ID}`);
    const sent = calls.find((c) => c.url.endsWith("/recipes") && c.method === "POST")!;
    expect(sent.body).toMatchObject({ title: "Torta di tutti", visibility: "public" });
  });
});

describe("bookmarks (docs/algoritmi/import.md §3.3)", () => {
  const BOOKMARK = "cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd";
  const bookmark = {
    id: BOOKMARK,
    url: "https://www.altro-sito.it/torta-salata",
    title: "Torta salata della zia",
    imageUrl: "https://img.altro-sito.it/torta.jpg",
    siteName: "altro-sito.it",
    createdAt: new Date().toISOString(),
  };

  it("lists them in «Da completare» among one's recipes, with «Scrivila tu» and «Togli»", async () => {
    let gone = false;
    const calls = renderAt("/ricette?mie=1", (url, method) => {
      if (url.includes("/recipes?")) return json({ items: [], nextCursor: null });
      if (url.endsWith("/recipe-bookmarks") && method === "GET") return json({ items: gone ? [] : [bookmark], limit: 200 });
      if (url.endsWith(`/recipe-bookmarks/${BOOKMARK}`) && method === "DELETE") {
        gone = true;
        return new Response(null, { status: 204 });
      }
      return undefined;
    });
    const section = await screen.findByRole("region", { name: "Da completare" });
    const row = within(section).getByRole("listitem");
    expect(row).toHaveTextContent("Torta salata della zia");
    expect(within(row).getByRole("link", { name: "altro-sito.it" })).toHaveAttribute("href", bookmark.url);
    // The source's image, only linked.
    const img = row.querySelector("img");
    expect(img).toHaveAttribute("src", bookmark.imageUrl);
    // The source stops serving it: the flat tile, never a broken image.
    fireEvent.error(img!);
    expect(row.querySelector("img")).toBeNull();
    expect(row.querySelector("svg")).not.toBeNull();
    expect(within(row).getByRole("link", { name: "Scrivila tu: Torta salata della zia" })).toHaveAttribute("href", `/ricette/nuova?segnalibro=${BOOKMARK}`);
    await userEvent.setup().click(within(row).getByRole("button", { name: "Togli il segnalibro: Torta salata della zia" }));
    expect(calls.some((c) => c.method === "DELETE" && c.url.endsWith(`/recipe-bookmarks/${BOOKMARK}`))).toBe(true);
    await vi.waitFor(() => expect(screen.queryByRole("region", { name: "Da completare" })).toBeNull());
  });

  it("is not shown in the whole catalog, only among one's recipes", async () => {
    const calls = renderAt("/ricette", (url) => (url.includes("/recipes?") ? json({ items: [], nextCursor: null }) : undefined));
    expect(await screen.findByRole("heading", { level: 1, name: "Boh, tutte le ricette" })).toBeInTheDocument();
    expect(calls.some((c) => c.url.endsWith("/recipe-bookmarks"))).toBe(false);
  });

  it("opens the recipe form with title and link, and sends the bookmark with the recipe", async () => {
    renderAt(`/ricette/nuova?segnalibro=${BOOKMARK}`, (url) => (url.endsWith(`/recipe-bookmarks/${BOOKMARK}`) ? json(bookmark) : undefined));
    expect(await screen.findByLabelText("Titolo")).toHaveValue("Torta salata della zia");
    expect(screen.getByText(/Dal segnalibro/)).toHaveTextContent("Dal segnalibro: altro-sito.it. Salvata, la ricetta cita questo link");
    expect(screen.getByRole("link", { name: "altro-sito.it" })).toHaveAttribute("href", bookmark.url);
    // Read before the form, not under «Salva ricetta».
    const lead = screen.getByText(/Dal segnalibro/);
    expect(lead.compareDocumentPosition(screen.getByLabelText("Titolo")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("says how to get a first recipe when only «Solo le mie ricette» is on and there is none", async () => {
    renderAt("/ricette?mie=1", (url, method) => {
      if (url.includes("/recipes?")) return json({ items: [], nextCursor: null });
      if (url.endsWith("/recipe-bookmarks") && method === "GET") return json({ items: [bookmark], limit: 200 });
      return undefined;
    });
    expect(await screen.findByText("Non hai ancora ricette tue.")).toBeInTheDocument();
    expect(screen.queryByText(/aumentare il tempo/)).toBeNull();
    expect(screen.getByRole("link", { name: "Scrivi una ricetta" })).toHaveAttribute("href", "/ricette/nuova");
    expect(screen.getByRole("link", { name: "Importa da un link" })).toHaveAttribute("href", "/importa");
  });

  it("takes the title from a report row, and survives a bookmark that is gone", async () => {
    renderAt("/ricette/nuova?titolo=Gnocchi%20di%20zucca");
    expect(await screen.findByLabelText("Titolo")).toHaveValue("Gnocchi di zucca");
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
    renderAt(`/ricette/nuova?segnalibro=${BOOKMARK}`, (url) =>
      url.endsWith(`/recipe-bookmarks/${BOOKMARK}`)
        ? json({ error: { code: "NOT_FOUND", message: "Non c'è.", fieldErrors: {}, retryable: false, requestId: "r" } }, 404)
        : undefined,
    );
    expect(await screen.findByText("Questo segnalibro non c'è più: forse ne hai già scritto la ricetta.")).toBeInTheDocument();
    expect(screen.getByLabelText("Titolo")).toHaveValue("");
  });
});
