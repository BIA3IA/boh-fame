import type { WheelFillResponse } from "@boh/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { fillCount, parseWheel, readWheel, wheelStorageKey, writeWheel } from "./storage.ts";

/** The page is lazy-loaded: on a busy machine its first render takes more than a second. */
const LAZY = { timeout: 8000 };

const R1 = "11111111-1111-4111-8111-111111111111";
const R2 = "22222222-2222-4222-8222-222222222222";

const FILL: WheelFillResponse = {
  personal: false,
  items: [
    { recipeId: R1, slug: "pasta-al-pesto", title: "Pasta al pesto", category: "primi", reason: "Ti era piaciuta", dietary: null },
    { recipeId: R2, slug: "hummus", title: "Hummus", category: "antipasti", reason: null, dietary: { status: "unverified", contains: [], notes: [], unrecognised: [] } },
  ],
};

const ACCOUNT_ID = "55555555-5555-4555-8555-555555555555";
const OTHER_ACCOUNT_ID = "66666666-6666-4666-8666-666666666666";
const GUEST = wheelStorageKey(null);
const ACCOUNT = wheelStorageKey(ACCOUNT_ID);

const ACCOUNT_ME = {
  principalId: ACCOUNT_ID,
  kind: "account",
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  account: { provider: "pocketid", email: "persona@example.com" },
  preferences: { locale: "it-IT", theme: "system", version: 0 },
};

function renderWheel(opts: { signedIn?: boolean } = {}) {
  const calls: Array<{ url: string; body: unknown }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
      if (url.endsWith("/meta")) return json({ name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } });
      if (url.endsWith("/me")) return opts.signedIn ? json(ACCOUNT_ME) : json({ error: { code: "SESSION_REQUIRED", message: "x", fieldErrors: {}, retryable: true, requestId: "r" } }, 401);
      // Since the fill, the person added an allergy: the recipe is checked again when it wins.
      if (url.endsWith(`/recipes/${R1}`)) return json({ id: R1, dietary: { status: "incompatible", contains: ["frutta a guscio"], notes: [], unrecognised: [] } });
      if (url.endsWith("/wheel-fill")) {
        calls.push({ url, body: JSON.parse(String(init?.body)) });
        return json(FILL);
      }
      return json({}, 404);
    }),
  );
  const router = createMemoryRouter(routes, { initialEntries: ["/ruota"] });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { calls };
}

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("personal wheel storage", () => {
  it("keeps only valid entries, at most 12, no duplicate ids", () => {
    expect(parseWheel(null)).toEqual([]);
    expect(parseWheel("{not json")).toEqual([]);
    expect(parseWheel(JSON.stringify({ id: "a" }))).toEqual([]);
    const raw = JSON.stringify([
      { id: "a", label: " Kebab ", note: "ti era piaciuta", recipe: { id: R1, slug: "kebab" } },
      { id: "a", label: "Doppione" },
      { id: "b", label: "" },
      { id: "c", label: "x".repeat(81) },
      { id: "d", label: "Sushi", recipe: { id: 3 } },
      { id: "e", label: "Ramen", recipe: { id: "non-un-uuid", slug: "ramen" } },
      ...Array.from({ length: 20 }, (_, i) => ({ id: `n${i}`, label: `Idea ${i}` })),
    ]);
    const parsed = parseWheel(raw);
    expect(parsed).toHaveLength(12);
    expect(parsed[0]).toEqual({ id: "a", label: "Kebab", note: "ti era piaciuta", recipe: { id: R1, slug: "kebab" } });
    expect(parsed[1]).toEqual({ id: "d", label: "Sushi" });
    expect(parsed[2]).toEqual({ id: "e", label: "Ramen" });
  });

  it("round-trips through localStorage and forgets an empty wheel", () => {
    writeWheel(GUEST, [{ id: "a", label: "Kebab" }]);
    expect(readWheel(GUEST)).toEqual([{ id: "a", label: "Kebab" }]);
    writeWheel(GUEST, []);
    expect(window.localStorage.getItem(GUEST)).toBeNull();
  });

  it("keeps one wheel per account on the same browser, and one for guests", () => {
    expect(wheelStorageKey(ACCOUNT_ID)).toContain(ACCOUNT_ID);
    expect(wheelStorageKey(ACCOUNT_ID)).not.toBe(wheelStorageKey(OTHER_ACCOUNT_ID));
    expect(wheelStorageKey(null)).not.toBe(wheelStorageKey(ACCOUNT_ID));
    writeWheel(wheelStorageKey(ACCOUNT_ID), [{ id: "a", label: "Kebab" }]);
    writeWheel(wheelStorageKey(OTHER_ACCOUNT_ID), [{ id: "b", label: "Sushi" }]);
    writeWheel(GUEST, [{ id: "c", label: "Pizza" }]);
    expect(readWheel(wheelStorageKey(ACCOUNT_ID))).toEqual([{ id: "a", label: "Kebab" }]);
    expect(readWheel(wheelStorageKey(OTHER_ACCOUNT_ID))).toEqual([{ id: "b", label: "Sushi" }]);
    expect(readWheel(GUEST)).toEqual([{ id: "c", label: "Pizza" }]);
    writeWheel(wheelStorageKey(OTHER_ACCOUNT_ID), []);
    expect(readWheel(wheelStorageKey(ACCOUNT_ID))).toEqual([{ id: "a", label: "Kebab" }]);
  });

  it("a note about food to use soon lasts one day: the idea stays, the date goes", () => {
    const raw = JSON.stringify([{ id: "a", label: "Torta", note: "usa spinaci, da finire entro domani", noteDay: "2026-12-18" }]);
    expect(parseWheel(raw, "2026-12-18")[0]).toEqual({ id: "a", label: "Torta", note: "usa spinaci, da finire entro domani", noteDay: "2026-12-18" });
    expect(parseWheel(raw, "2026-12-19")[0]).toEqual({ id: "a", label: "Torta" });
  });

  it("fills up to eight entries, then up to twelve", () => {
    expect(fillCount(0)).toBe(8);
    expect(fillCount(3)).toBe(5);
    expect(fillCount(8)).toBe(4);
    expect(fillCount(12)).toBe(0);
  });
});

describe("«Boh, sceglie la ruota»", { timeout: 20_000 }, () => {
  it("adds and removes ideas by hand, refuses duplicates, and remembers them", async () => {
    renderWheel();
    const input = await screen.findByLabelText("Un'idea", {}, LAZY);
    fireEvent.change(input, { target: { value: "Kebab" } });
    fireEvent.click(screen.getByRole("button", { name: "Aggiungi" }));
    fireEvent.change(input, { target: { value: "  kebab " } });
    fireEvent.click(screen.getByRole("button", { name: "Aggiungi" }));
    expect(screen.getByText("«kebab» è già sulla ruota.")).toBeInTheDocument();
    fireEvent.change(input, { target: { value: "Sushi" } });
    fireEvent.click(screen.getByRole("button", { name: "Aggiungi" }));
    expect(readWheel(GUEST).map((e) => e.label)).toEqual(["Kebab", "Sushi"]);
    fireEvent.click(screen.getByRole("button", { name: "Togli «Kebab» dalla ruota" }));
    expect(readWheel(GUEST).map((e) => e.label)).toEqual(["Sushi"]);
    expect(screen.getByRole("button", { name: "Gira la ruota" })).toBeDisabled();
    expect(screen.getByText("Servono almeno due idee per girare.")).toBeInTheDocument();
  });

  it("after ✕ focus goes to the next idea, then to the list's heading", async () => {
    writeWheel(GUEST, [
      { id: "a", label: "Kebab" },
      { id: "b", label: "Sushi" },
      { id: "c", label: "Pizza" },
    ]);
    renderWheel();
    const kebab = await screen.findByRole("button", { name: "Togli «Kebab» dalla ruota" }, LAZY);
    kebab.focus();
    fireEvent.click(kebab);
    expect(screen.getByRole("button", { name: "Togli «Sushi» dalla ruota" })).toHaveFocus();
    // The last row: focus to the one before it.
    fireEvent.click(screen.getByRole("button", { name: "Togli «Pizza» dalla ruota" }));
    expect(screen.getByRole("button", { name: "Togli «Sushi» dalla ruota" })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Togli «Sushi» dalla ruota" }));
    expect(screen.getByRole("heading", { name: /Sulla ruota/ })).toHaveFocus();
  });

  it("fills with recipes, skipping those already there, and a recipe winner links to it", async () => {
    writeWheel(GUEST, [{ id: "x", label: "Hummus" }]);
    const { calls } = renderWheel();
    // Guests are told what an account adds.
    expect(await screen.findByText(/Con un account la riempiamo/, {}, LAZY)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Non lo so, riempila tu" }));
    await waitFor(() => expect(readWheel(GUEST)).toHaveLength(2));
    expect(calls[0]!.body).toEqual({ count: 7, exclude: [] });
    // «Hummus» was already there by hand: only the pesto joins, with why.
    const legend = screen.getByRole("list", { name: "Piatti sulla ruota" });
    expect(legend).toHaveTextContent("Pasta al pesto");
    expect(legend).toHaveTextContent("ti era piaciuta");
    expect(screen.getByText("Aggiunta una ricetta.")).toBeInTheDocument();

    vi.useFakeTimers();
    vi.spyOn(crypto, "getRandomValues").mockImplementation((a) => {
      (a as Uint32Array)[0] = 2 ** 31 + 1; // [0.5, 1) of two entries: the second, the pesto
      return a;
    });
    fireEvent.click(screen.getByRole("button", { name: "Gira la ruota" }));
    expect(screen.getByRole("button", { name: "La ruota gira…" })).toBeDisabled();
    await act(async () => vi.advanceTimersByTime(7000));
    const winner = screen.getByRole("region", { name: "Pasta al pesto" });
    expect(within(winner).getByRole("link", { name: "Apri la ricetta" })).toHaveAttribute("href", `/ricette/${R1}/pasta-al-pesto`);
    expect(screen.getByRole("button", { name: "Rigira" })).toBeEnabled();
  });

  it("checks a recipe that won against today's allergies", async () => {
    writeWheel(ACCOUNT, [
      { id: "a", label: "Pasta al pesto", recipe: { id: R1, slug: "pasta-al-pesto" } },
      { id: "b", label: "Kebab" },
    ]);
    renderWheel({ signedIn: true });
    await screen.findByText(/La riempiamo dai tuoi gusti/, {}, LAZY);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.spyOn(crypto, "getRandomValues").mockImplementation((a) => {
      (a as Uint32Array)[0] = 0; // the first slice, the pesto
      return a;
    });
    fireEvent.click(screen.getByRole("button", { name: "Gira la ruota" }));
    await act(async () => vi.advanceTimersByTime(7000));
    // Fake timers keep running with the clock (shouldAdvanceTime), so the recipe query settles.
    const winner = screen.getByRole("region", { name: "Pasta al pesto" });
    await waitFor(() => expect(winner).toHaveTextContent("Contiene: frutta a guscio"), LAZY);
  });

  it("shows a signed-in account its own wheel, not the guest's or another account's", async () => {
    writeWheel(GUEST, [{ id: "g", label: "Ruota dell'ospite" }]);
    writeWheel(wheelStorageKey(OTHER_ACCOUNT_ID), [{ id: "o", label: "Ruota di un altro" }]);
    writeWheel(ACCOUNT, [{ id: "m", label: "Kebab" }]);
    renderWheel({ signedIn: true });
    const legend = await screen.findByRole("list", { name: "Piatti sulla ruota" }, LAZY);
    expect(legend).toHaveTextContent("Kebab");
    expect(legend).not.toHaveTextContent("Ruota dell'ospite");
    expect(legend).not.toHaveTextContent("Ruota di un altro");
    const input = screen.getByLabelText("Un'idea");
    fireEvent.change(input, { target: { value: "Sushi" } });
    fireEvent.click(screen.getByRole("button", { name: "Aggiungi" }));
    expect(readWheel(ACCOUNT).map((e) => e.label)).toEqual(["Kebab", "Sushi"]);
    expect(readWheel(GUEST).map((e) => e.label)).toEqual(["Ruota dell'ospite"]);
    expect(readWheel(wheelStorageKey(OTHER_ACCOUNT_ID)).map((e) => e.label)).toEqual(["Ruota di un altro"]);
  });
});
