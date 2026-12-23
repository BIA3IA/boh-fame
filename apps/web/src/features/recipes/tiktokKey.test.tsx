import type { AiKeyStatus, ImportBatch, ImportItem, ImportToCheckList, Me, RecipeDraft, SourceRegistry } from "@boh/contracts";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { apiError, type Handler, json, renderRoutes, stubApi } from "../../test-utils.tsx";

/** TikTok needs the person's own AI key (docs/algoritmi/chiavi-ai.md §4): what «Importa» says and does. */

const BATCH = "11111111-1111-4111-8111-111111111111";
const DRAFT = "44444444-4444-4444-8444-444444444444";
const VIDEO = "https://www.tiktok.com/@cuoca.finta/video/7000000000000000001";
const OTHER = "https://ricette.giallozafferano.it/Prova.html";
const REQUIRED = "Per importare da TikTok serve una tua chiave AI: aggiungila nelle impostazioni, poi riprova.";
const slow = { timeout: 5000 };

const me: Me = {
  principalId: "55555555-5555-4555-8555-555555555555",
  kind: "account",
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  account: { provider: "pocketid", email: null },
  personalVoice: false,
  preferences: { locale: "it-IT", theme: "system", version: 0 },
};
const source = (key: string, name: string, host: string): SourceRegistry["recipeSources"][number] => ({
  id: crypto.randomUUID(),
  key,
  name,
  allowedHosts: [host],
  status: "enabled",
  permissions: { fetchAllowed: true, storePrivateAllowed: true, publishMetadataAllowed: false, publishInstructionsAllowed: false, publishImagesAllowed: false, sendToAIAllowed: key === "tiktok" },
  limits: { rateLimitPerMinute: 6, timeoutMs: 10000, maxResponseBytes: 5242880 },
  rightsReference: null,
  reviewedAt: null,
  parserVersion: "x",
});
const registry = (...keys: string[]): SourceRegistry => ({
  recipeSources: [source("giallozafferano", "GialloZafferano", "ricette.giallozafferano.it"), source("tiktok", "TikTok", "www.tiktok.com")].filter((s) => keys.includes(s.key)),
  priceProviders: [],
});
const none: AiKeyStatus = { available: true, key: null };
const withKey = (state: "ok" | "refused" | "unreadable"): AiKeyStatus => ({ available: true, key: { provider: "anthropic", last4: "abcd", savedAt: "2026-12-22T10:00:00.000Z", state } });
const row = (over: Partial<ImportItem>): ImportItem => ({
  id: crypto.randomUUID(),
  position: 0,
  url: VIDEO,
  status: "failed",
  errorCode: "AI_KEY_REQUIRED",
  message: REQUIRED,
  retryable: true,
  sourceName: "TikTok",
  sourceRatePerMinute: 6,
  title: null,
  draftId: null,
  draftVersion: null,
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
  counts: { total: 2, pending: 0, ready: 1, imported: 0, duplicate: 0, failed: 1, cancelled: 0 },
  items: [row({}), row({ position: 1, url: OTHER, status: "ready", errorCode: null, message: null, retryable: false, sourceName: "GialloZafferano", title: "Pasta finta", draftId: DRAFT, draftVersion: 0 })],
};

const pendingRows = batch.items.map((i) => ({ ...i, batchId: BATCH, batchCreatedAt: batch.createdAt, imageUrl: null, author: null, ingredientLines: i.draftId ? 3 : null, ingredientsToConfirm: i.draftId ? 0 : null }));
const toCheck: ImportToCheckList = { items: pendingRows, ready: 1, pending: 0, failed: 1 };

function open(path: string, handlers: Record<string, Handler>, sources = registry("giallozafferano", "tiktok")) {
  const fetched = stubApi({
    "GET /meta": () => json({ name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } }),
    "GET /me": () => json(me),
    "GET /me/dietary": () => json({ allergens: [], avoidedIngredients: [] }),
    "POST /sessions/guest": () => json(me),
    "GET /sources": () => json(sources),
    "GET /recipe-imports/to-check": () => json(toCheck),
    "GET /recipe-imports/recipes": () => json({ items: [], total: 0 }),
    [`GET /recipe-imports/${BATCH}`]: () => json(batch),
    ...handlers,
  });
  return { fetched, ...renderRoutes(routes, path) };
}

Element.prototype.scrollIntoView = () => {};
afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe("«Importa» without an AI key", () => {
  it("says before pasting that TikTok needs one, with the button to Settings", async () => {
    open("/importa", { "GET /me/ai-key": () => json(none) });
    const where = await screen.findByRole("region", { name: "Da dove si importa" }, slow);
    expect(await within(where).findByText("Il video. Serve la tua chiave AI")).toBeInTheDocument();
    expect(within(where).getByRole("link", { name: "Aggiungi la chiave" })).toHaveAttribute("href", "/impostazioni#chiave-ai");
  });

  it("says nothing with a key that works, or where TikTok is off; without the button where nobody can save one", async () => {
    const first = open("/importa", { "GET /me/ai-key": () => json(withKey("ok")) });
    await screen.findByLabelText("Il link della ricetta", {}, slow);
    await waitFor(() => expect(first.client.getQueryData(["me", "ai-key"])).toBeTruthy());
    expect(screen.getByText("Il video, con la tua chiave AI")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Aggiungi la chiave" })).toBeNull();
    first.unmount();
    const empty = { items: [], ready: 0, pending: 0, failed: 0 } satisfies ImportToCheckList;
    const off = open("/importa", { "GET /me/ai-key": () => json(none), "GET /recipe-imports/to-check": () => json(empty) }, registry("giallozafferano"));
    await screen.findByRole("heading", { name: "GialloZafferano" }, slow);
    expect(within(screen.getByRole("region", { name: "Da dove si importa" })).queryByText(/chiave AI/)).toBeNull();
    expect(off.fetched.mock.calls.some(([u]) => u.includes("ai-key"))).toBe(false);
    off.unmount();
    open("/importa", { "GET /me/ai-key": () => json({ available: false, key: null }) });
    expect(await screen.findByText("Per ora non si può importare", {}, slow)).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Da dove si importa" })).queryByRole("link")).toBeNull();
  });

  it.each([
    ["refused", "Il video. La tua chiave AI è stata rifiutata", "Sostituisci la chiave"],
    ["unreadable", "Il video. La tua chiave AI va scritta di nuovo", "Riscrivi la chiave"],
  ] as const)("says what to do with a key that does not work: %s", async (state, text, action) => {
    open("/importa", { "GET /me/ai-key": () => json(withKey(state)) });
    expect(await screen.findByText(text, {}, slow)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: action })).toHaveAttribute("href", "/impostazioni#chiave-ai");
  });

  it("a refused link says why; Settings saves the key and leads back to the link, still there", async () => {
    const user = userEvent.setup();
    let status = none;
    const { router } = open("/importa", {
      "GET /me/ai-key": () => json(status),
      "PUT /me/ai-key": () => json((status = withKey("ok"))),
      "POST /recipe-imports": () => apiError(403, "AI_KEY_REQUIRED", REQUIRED),
    });
    await user.type(await screen.findByLabelText("Il link della ricetta", {}, slow), VIDEO);
    await user.click(screen.getByRole("button", { name: "Importa" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(REQUIRED);
    await user.click(screen.getByRole("link", { name: "Aggiungi la chiave" }));
    await user.type(await screen.findByLabelText("La tua chiave", {}, slow), "sk-ant-finta-0123456789-abcd");
    await user.click(screen.getByRole("button", { name: "Salva la chiave" }));
    await user.click(await screen.findByRole("link", { name: "Torna all'importazione" }));
    expect(router.state.location.pathname).toBe("/importa");
    expect(await screen.findByLabelText("Il link della ricetta")).toHaveValue(VIDEO);
    expect(screen.queryByRole("link", { name: "Aggiungi la chiave" })).toBeNull();
  });

  it("keeps many links too, for this account only", async () => {
    const user = userEvent.setup();
    const first = open("/importa", { "GET /me/ai-key": () => json(none) });
    await user.click(await screen.findByLabelText("Il link della ricetta", {}, slow));
    await user.paste(`${VIDEO}\n${OTHER}`);
    first.unmount();
    const again = open("/importa", { "GET /me/ai-key": () => json(none) });
    expect(await screen.findByLabelText("Il link della ricetta", {}, slow)).toHaveValue(`${VIDEO}\n${OTHER}`);
    again.unmount();
    open("/importa", { "GET /me/ai-key": () => json(none), "GET /me": () => json({ ...me, principalId: "66666666-6666-4666-8666-666666666666" }) });
    expect(await screen.findByLabelText("Il link della ricetta", {}, slow)).toHaveValue("");
  });

  it("the row of a TikTok link leads to Settings, and to «Riprova» once the key works", async () => {
    let status = none;
    const first = open(`/importa?lotto=${BATCH}`, { "GET /me/ai-key": () => json(status) });
    const link = await screen.findByRole("link", { name: /^Aggiungi la chiave AI per: / }, slow);
    const li = link.closest("li")!;
    expect(within(li).getByText(new RegExp(REQUIRED))).toBeInTheDocument();
    expect(within(li).getAllByRole("button").map((x) => x.textContent)).toEqual(["Toglila"]);
    // Trying again without the key would only fail again.
    expect(screen.queryByRole("button", { name: /^Riprova/ })).toBeNull();
    expect(screen.getByRole("link", { name: /Controlla e salva: Pasta finta/ })).toBeInTheDocument();
    first.unmount();
    status = withKey("ok");
    open(`/importa?lotto=${BATCH}`, { "GET /me/ai-key": () => json(status) });
    expect(await screen.findByRole("button", { name: /^Riprova: / }, slow)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^Aggiungi la chiave/ })).toBeNull();
  });

  it("a row does not ask for a key while it is not known whether there is one", async () => {
    let answer = (_: Response) => {};
    open("/importa", { "GET /me/ai-key": () => new Promise<Response>((resolve) => (answer = resolve)) });
    const failures = await screen.findByRole("region", { name: /^Non riuscite/ }, slow);
    expect(within(failures).getByRole("button", { name: /^Toglila/ })).toBeInTheDocument();
    expect(within(failures).queryByRole("link", { name: /^Aggiungi la chiave/ })).toBeNull();
    answer(json(none));
    expect(await within(failures).findByRole("link", { name: /^Aggiungi la chiave/ })).toBeInTheDocument();
  });

  it("«Aggiungi il video» gives way to the reason and the button to Settings", async () => {
    const draft: RecipeDraft = {
      id: DRAFT,
      version: 0,
      status: "ready",
      sourceKey: "tiktok",
      sourceName: "TikTok",
      canonicalUrl: VIDEO,
      author: "cuoca.finta",
      imageUrl: null,
      recipe: {
        title: "Pasta finta",
        description: null,
        yield: { raw: null, kind: "unknown", value: null },
        times: { prepMinutes: null, cookMinutes: null, restMinutes: null, activeMinutes: null, totalMinutes: null, totalIsDerived: false },
        difficulty: "unknown",
        categories: ["primi"],
        occasions: [],
        attributes: [],
        ingredients: [],
        steps: [],
      },
      resolutions: {},
      notes: [],
      existingRecipeId: null,
      committedRecipeId: null,
      importedAt: new Date().toISOString(),
      batchId: BATCH,
      inferredCategory: false,
      publicCopyId: null,
      restorableUntil: null,
      video: { authorHandle: "cuoca.finta", authorUrl: "https://www.tiktok.com/@cuoca.finta", caption: "#pasta" },
      transcript: null,
      videoUpload: { allowed: false, needsKey: true, reason: REQUIRED, uploadsLeftToday: 10, maxBytes: 1024, maxSeconds: 180 },
    } as unknown as RecipeDraft;
    open(`/importazioni/${DRAFT}`, { "GET /me/ai-key": () => json(none), [`GET /recipe-drafts/${DRAFT}`]: () => json(draft) });
    // The row about the source is closed until asked for.
    await userEvent.click(await screen.findByText(/^Da TikTok/, {}, slow));
    expect(await screen.findByRole("link", { name: "Vai alle impostazioni" })).toHaveAttribute("href", "/impostazioni#chiave-ai");
    expect(screen.getByText(REQUIRED)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Aggiungi il video" })).toBeNull();
  });
});
