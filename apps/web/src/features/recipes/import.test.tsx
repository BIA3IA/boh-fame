import type { ImportBatch, ImportSelectionList, Me, RecipeDraft, RecipeInput, SourceRegistry } from "@boh/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";

const upload = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock("../../lib/upload.ts", () => ({ uploadFile: (...args: unknown[]) => upload.fn(...args) }));

const BATCH = "11111111-1111-4111-8111-111111111111";
const ACCOUNT_ME: Me = {
  principalId: "55555555-5555-4555-8555-555555555555",
  kind: "account",
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  account: { provider: "pocketid", email: "persona@example.com" },
  preferences: { locale: "it-IT", theme: "system", version: 0 },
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
const selections: ImportSelectionList = {
  items: [
    {
      key: "giallozafferano-classici",
      title: "I grandi classici di GialloZafferano",
      description: "Una selezione di prova.",
      sourceName: "GialloZafferano",
      available: true,
      recipes: [{ title: "Piatto di prova", url: "https://ricette.giallozafferano.it/Prova.html" }],
    },
  ],
};
const item = (over: Partial<ImportBatch["items"][number]>): ImportBatch["items"][number] => ({
  id: crypto.randomUUID(),
  position: 0,
  url: "https://ricette.giallozafferano.it/Prova.html",
  status: "queued",
  errorCode: null,
  message: null,
  retryable: false,
  sourceName: "GialloZafferano",
  title: null,
  draftId: null,
  recipeId: null,
  updatesExisting: false,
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
  batchId: BATCH,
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

function renderAt(path: string, override?: (url: string, method: string) => Response | undefined) {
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
      if (url.endsWith("/recipe-imports/selections")) return json(selections);
      if (url.endsWith("/recipe-imports")) return json({ items: [] });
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
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe("/importa", () => {
  it("offers pasting links, the curated selection and manual entry", async () => {
    renderAt("/importa");
    expect(await screen.findByRole("heading", { level: 1, name: "Boh, importa ricette" })).toBeInTheDocument();
    expect(await screen.findByText("GialloZafferano", { selector: "strong" })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Importa la selezione consigliata" })).toBeEnabled();
    expect(screen.getByRole("link", { name: "Nuova ricetta" })).toHaveAttribute("href", "/ricette/nuova");
    const importButton = screen.getByRole("button", { name: "Importa" });
    expect(importButton).toBeDisabled();
    const area = screen.getByLabelText("Incolla i link");
    await userEvent.type(area, "https://ricette.giallozafferano.it/A.html{enter}https://ricette.giallozafferano.it/B.html");
    expect(screen.getByText("2 link")).toBeInTheDocument();
    expect(importButton).toBeEnabled();
  });

  it("shows each item's state in plain words, with the right action", async () => {
    renderAt(`/importa?lotto=${BATCH}`);
    expect(await screen.findByRole("heading", { name: "La tua importazione" })).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Pagine lette" })).toHaveAttribute("aria-valuenow", "3");
    expect(screen.getByRole("link", { name: "Controlla e salva: Pasta di prova" })).toHaveAttribute("href", `/importazioni/${DRAFT}`);
    expect(screen.getByText(/Questo sito non è ancora importabile/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Riprova: / })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Riprova le non riuscite (1)" })).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: /Scrivila a mano/ })).toHaveLength(1);
    expect(document.body.textContent).not.toMatch(/SSRF|UNSUPPORTED_SOURCE|FETCH_TIMEOUT/);
  });

  it("links an item already in the catalog instead of importing it again", async () => {
    const inCatalog: ImportBatch = {
      ...batch,
      counts: { total: 1, pending: 0, ready: 0, imported: 0, duplicate: 1, failed: 0, cancelled: 0 },
      items: [item({ status: "duplicate", errorCode: "DUPLICATE_RECIPE", message: "Qualcuno l'ha importata prima di te: aprila da qui.", title: "Torta di tutti", recipeId: PUBLIC_ID })],
    };
    renderAt(`/importa?lotto=${BATCH}`, (url) => (url.endsWith(`/recipe-imports/${BATCH}`) ? json(inCatalog) : undefined));
    expect(await screen.findByText("Già nel catalogo")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Apri: Torta di tutti" })).toHaveAttribute("href", `/ricette/${PUBLIC_ID}`);
  });

  it("answers a single link already in the catalog with «C'è già: apri la ricetta»", async () => {
    renderAt("/importa", (url, method) =>
      url.endsWith("/sessions/guest") ? json(ACCOUNT_ME) : url.endsWith("/recipe-imports") && method === "POST" ? duplicate() : undefined,
    );
    const area = await screen.findByLabelText("Incolla i link");
    await userEvent.type(area, "https://ricette.giallozafferano.it/Torta.html");
    await userEvent.click(screen.getByRole("button", { name: "Importa" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/C'è già: apri la ricetta «Torta di tutti»/);
    expect(within(alert).getByRole("link", { name: "apri la ricetta" })).toHaveAttribute("href", `/ricette/${PUBLIC_ID}`);
  });
});

describe("/importazioni/:draftId", () => {
  it("shows the source, what to check, and the prefilled form", async () => {
    renderAt(`/importazioni/${DRAFT}`);
    // The review page is a lazy chunk: under a loaded machine its first render takes more than 1 s.
    expect(await screen.findByRole("heading", { level: 1, name: "Controlla e salva" }, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Apri la ricetta originale" })).toHaveAttribute("href", draft.canonicalUrl);
    expect(screen.getByText(/Autrice Finta/)).toBeInTheDocument();
    const notes = screen.getByRole("region", { name: "Da controllare (1)" });
    expect(within(notes).getByText(/una pentola/)).toBeInTheDocument();
    expect(screen.getByLabelText("Titolo")).toHaveValue("Pasta di prova");
    expect(screen.getByLabelText("Ingredienti, uno per riga")).toHaveValue("200 g di pasta");
    expect(screen.getByRole("button", { name: "Salva nel catalogo" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Salva la bozza per dopo" })).toBeEnabled();
    expect(screen.getByText(/Salvandola la metti nel catalogo: la leggono tutti/)).toBeInTheDocument();
  });

  it("links the public copy when someone saved the same page first", async () => {
    renderAt(`/importazioni/${DRAFT}`, (url, method) => (url.endsWith("/commit") && method === "POST" ? duplicate() : undefined));
    await userEvent.click(await screen.findByRole("button", { name: "Salva nel catalogo" }));
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByRole("link", { name: "apri la ricetta" })).toHaveAttribute("href", `/ricette/${PUBLIC_ID}`);
    expect(screen.getByText(/Qualcuno l'ha importata prima di te/)).toBeInTheDocument();
  });
});

describe("/importazioni/:draftId for a TikTok video", () => {
  it("links the video, shows the caption and credits the author, with no copied media", async () => {
    renderAt(`/importazioni/${VIDEO_DRAFT}`);
    // The review page is a lazy chunk: under a loaded machine its first render takes more than 1 s.
    expect(await screen.findByRole("heading", { level: 1, name: "Controlla e salva" }, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Da TikTok · @cuoca.finta" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Guarda il video originale" })).toHaveAttribute("href", videoDraft.video!.url);
    expect(screen.getByText("Didascalia del video")).toBeInTheDocument();
    expect(screen.getByText(/ricetta nel video!/)).toBeInTheDocument();
    expect(screen.getByText(/il video resta sulla piattaforma/)).toBeInTheDocument();
    expect(document.querySelector("video, iframe")).toBeNull();
    // The voice feature is off on this server: nothing about it shows.
    expect(screen.queryByText("La ricetta è detta nel video?")).toBeNull();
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
  const canUpload: RecipeDraft = { ...videoDraft, videoUpload: { allowed: true, reason: null, uploadsLeftToday: 10, ...LIMITS } };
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
    expect(await screen.findByRole("heading", { name: "È questo video?" }, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByText(/Vi servono 320 g di spaghetti/)).toBeInTheDocument();
    const title = screen.getByLabelText("Titolo");
    await userEvent.clear(title);
    await userEvent.type(title, "Pasta al limone di prova");
    await userEvent.click(screen.getByRole("button", { name: "Sì, usa le parole del video" }));

    expect(await screen.findByRole("heading", { name: "Parole del video usate" })).toBeInTheDocument();
    const sent = calls.find((c) => c.url.endsWith("/transcript"))!;
    expect(sent.body).toMatchObject({ expectedVersion: 0, decision: "confirm", recipe: { title: "Pasta al limone di prova" } });
    expect(screen.getByText(/Dal video: ingredienti/)).toBeInTheDocument();
    expect(screen.getByLabelText("Ingredienti, uno per riga")).toHaveValue("320 g di spaghetti");

    // «Forse manca»: one tap adds the line the caption did not have.
    await userEvent.click(screen.getByRole("button", { name: "Aggiungi 2 limoni" }));
    expect(screen.getByLabelText("Ingredienti, uno per riga")).toHaveValue("320 g di spaghetti\n2 limoni");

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
    await userEvent.type(screen.getByLabelText("Ingredienti, uno per riga"), "2 uova");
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
